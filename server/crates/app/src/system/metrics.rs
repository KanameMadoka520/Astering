//! Host counters require all four explicit read-only mounts. Application
//! counters are independent cgroup v2 samples and never stand in for the host.
use super::*;
use chrono::{DateTime, Utc};
use rustix::fs::{self, Mode, OFlags};
use sqlx::PgPool;
use std::{
    io::Read,
    path::{Path, PathBuf},
    sync::Mutex,
    time::{Duration, Instant},
};
use tokio::sync::Mutex as AsyncMutex;

#[derive(Default)]
struct Cache {
    reply: Option<(Instant, Value)>,
    host: Option<Cpu>,
    application: Option<(Instant, u64)>,
}

pub(super) struct Telemetry {
    root: PathBuf,
    started: DateTime<Utc>,
    origin: Instant,
    storage: Arc<Mutex<storage::Snapshot>>,
    cache: AsyncMutex<Cache>,
}
impl Telemetry {
    pub fn new(root: PathBuf) -> Self {
        Self {
            root,
            started: Utc::now(),
            origin: Instant::now(),
            storage: Arc::default(),
            cache: AsyncMutex::default(),
        }
    }
    pub async fn read(&self, pool: &PgPool) -> Result<Value> {
        let mut cache = self.cache.lock().await;
        if let Some((at, value)) = &cache.reply
            && at.elapsed() < Duration::from_secs(5)
        {
            return Ok(value.clone());
        }
        let root = self.root.clone();
        let now = Instant::now();
        let (host, app, data) = tokio::task::spawn_blocking(move || {
            (
                Host::sample(
                    Path::new("/run/aster-host-proc"),
                    Path::new("/run/tcymc-host-proc"),
                ),
                application(),
                disk(&root),
            )
        })
        .await
        .map_err(|_| Problem::Request(StatusCode::SERVICE_UNAVAILABLE, 0, "Status unavailable."))?;
        let healthy = matches!(
            tokio::time::timeout(
                Duration::from_secs(1),
                sqlx::query("SELECT 1").execute(pool)
            )
            .await,
            Ok(Ok(_))
        );
        let cpu = cache.host.and_then(|prev| host.cpu?.percent(prev));
        let current = app.usage.map(|u| (now, u));
        let app_cpu = application_percent(cache.application, current);
        let body = json!({
            "scope":"host","host_metrics_available":host.valid(),
            "version":env!("CARGO_PKG_VERSION"),"started":self.started,
            "uptime_seconds":self.origin.elapsed().as_secs(),"host_uptime_seconds":host.uptime,
            "sampled":Utc::now(),"healthy":healthy,
            "cpu_percent":cpu.map(|c|c[0]),"cpu_io_wait_percent":cpu.map(|c|c[1]),
            "cpu_steal_percent":cpu.map(|c|c[2]),"cpu_cores":host.cores,"load_average":host.load,
            "memory_used":host.ram.map(|(t,a)|t-a),"memory_available":host.ram.map(|(_,a)|a),
            "memory_total":host.ram.map(|(t,_)|t),"disk_used":data.map(|d|d.0),
            "disk_total":data.map(|d|d.1),
            "application":{"cpu_percent":app_cpu,"cpu_cores":app.capacity,
                "memory_used":app.used,"memory_limit":app.limit,
                "gpu_status":if app.gpu{"unavailable"}else{"not_assigned"},"gpu_percent":null,
                "storage":storage::latest(&self.storage,pool,&self.root)}
        });
        cache.host = host.cpu;
        cache.application = current;
        cache.reply = Some((now, body.clone()));
        Ok(body)
    }
}
fn disk(root: &Path) -> Option<(u64, u64)> {
    let s = fs::statvfs(root).ok()?;
    let unit = s.f_frsize;
    if unit == 0 {
        return None;
    }
    let used = s.f_blocks.checked_sub(s.f_bfree)?.checked_mul(unit)?;
    Some((used, used.checked_add(s.f_bavail.checked_mul(unit)?)?))
}
fn read(root: &Path, name: &str) -> String {
    fn text(path: PathBuf) -> Option<String> {
        const LIMIT: u64 = 4 * 1024 * 1024;
        let fd = fs::open(
            path,
            OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::CLOEXEC,
            Mode::empty(),
        )
        .ok()?;
        let mut result = String::new();
        std::fs::File::from(fd)
            .take(LIMIT + 1)
            .read_to_string(&mut result)
            .ok()?;
        (result.len() as u64 <= LIMIT).then_some(result)
    }
    text(root.join(name)).unwrap_or_default()
}

fn field(text: &str, name: &str) -> Option<u64> {
    text.lines().find_map(|line| {
        let mut fields = line.split_whitespace();
        if fields.next()?.trim_end_matches(':') != name {
            return None;
        }
        fields.next()?.parse().ok()
    })
}
#[derive(Clone, Copy)]
struct Cpu {
    total: u64,
    idle: u64,
    wait: u64,
    steal: u64,
}
impl Cpu {
    fn read(text: &str) -> Option<Self> {
        let mut row = text
            .lines()
            .map(str::split_whitespace)
            .find_map(|mut row| (row.next() == Some("cpu")).then_some(row))?;
        let mut vals = [0u64; 8];
        for v in &mut vals {
            *v = row.next()?.parse().ok()?;
        }
        Some(Self {
            total: vals.into_iter().try_fold(0u64, u64::checked_add)?,
            idle: vals[3],
            wait: vals[4],
            steal: vals[7],
        })
    }
    fn percent(self, old: Self) -> Option<[f64; 3]> {
        let total = self.total.checked_sub(old.total)?;
        let idle = self.idle.checked_sub(old.idle)?;
        let wait = self.wait.checked_sub(old.wait)?;
        let steal = self.steal.checked_sub(old.steal)?;
        let busy = total.checked_sub(idle)?.checked_sub(wait)?;
        if total == 0 || steal > busy {
            return None;
        }
        Some([busy, wait, steal].map(|n| 100.0 * n as f64 / total as f64))
    }
}
fn numbers(text: &str, n: usize) -> Option<Vec<f64>> {
    let mut parts = text.split_whitespace();
    (0..n)
        .map(|_| {
            parts
                .next()?
                .parse::<f64>()
                .ok()
                .filter(|v| v.is_finite() && *v >= 0.)
        })
        .collect()
}
struct Host {
    cpu: Option<Cpu>,
    cores: usize,
    ram: Option<(u64, u64)>,
    load: Vec<f64>,
    uptime: Option<u64>,
}
impl Host {
    fn valid(&self) -> bool {
        self.cpu.is_some()
            && self.cores > 0
            && self.ram.is_some()
            && self.load.len() == 3
            && self.uptime.is_some()
    }
    fn sample(main: &Path, legacy: &Path) -> Self {
        let candidate = Self::at(main);
        if !candidate.valid() {
            let secondary = Self::at(legacy);
            if secondary.valid() {
                return secondary;
            }
        }
        candidate
    }
    fn at(root: &Path) -> Self {
        let stat = read(root, "stat");
        let cpu = Cpu::read(&stat);
        let cores = if cpu.is_some() {
            stat.lines()
                .filter_map(|line| {
                    line.split_whitespace()
                        .next()?
                        .strip_prefix("cpu")?
                        .parse::<u32>()
                        .ok()
                })
                .count()
        } else {
            0
        };
        let m = read(root, "meminfo");
        let ram = field(&m, "MemTotal")
            .zip(field(&m, "MemAvailable"))
            .filter(|&(t, a)| t > 0 && t >= a)
            .and_then(|(t, a)| Some((t.checked_mul(1024)?, a.checked_mul(1024)?)));
        let load = numbers(&read(root, "loadavg"), 3).unwrap_or_default();
        let uptime = numbers(&read(root, "uptime"), 1)
            .and_then(|v| (v[0] < i64::MAX as f64).then_some(v[0] as u64));
        Self {
            cpu,
            cores,
            ram,
            load,
            uptime,
        }
    }
}

fn capacity(max: &str, set: &str) -> Option<f64> {
    let mut n = 0u64;
    let mut prev = None;
    for s in set.trim().split(',').filter(|s| !s.is_empty()) {
        let (lo, hi) = s.split_once('-').unwrap_or((s, s));
        let low = lo.parse::<u32>().ok()?;
        let high = hi.parse::<u32>().ok()?;
        if prev.is_some_and(|p| p >= low) {
            return None;
        }
        n += u64::from(high.checked_sub(low)?) + 1;
        prev = Some(high);
    }
    let mut pair = max.split_whitespace();
    let quota = pair.next().and_then(|v| v.parse::<u64>().ok());
    let period = pair.next().and_then(|v| v.parse::<u64>().ok());
    if let Some((q, p)) = quota.zip(period).filter(|&(q, p)| q > 0 && p > 0) {
        let max = q as f64 / p as f64;
        Some(if n > 0 { max.min(n as f64) } else { max })
    } else {
        (n > 0).then_some(n as f64)
    }
}

#[derive(Default)]
struct Container {
    usage: Option<u64>,
    capacity: Option<f64>,
    used: Option<u64>,
    limit: Option<u64>,
    gpu: bool,
}
fn application() -> Container {
    let gpu = ["/dev", "/dev/dri"]
        .into_iter()
        .filter_map(|d| std::fs::read_dir(d).ok())
        .flatten()
        .flatten()
        .any(|e| {
            e.file_name().to_str().is_some_and(|n| {
                ["nvidia", "renderD"]
                    .iter()
                    .any(|p| n.strip_prefix(p).is_some_and(|i| i.parse::<u32>().is_ok()))
            })
        });
    let root = Path::new("/sys/fs/cgroup");
    let group = read(Path::new("/proc/self"), "cgroup");
    let Some(relative) = group.lines().find_map(|s| s.strip_prefix("0::/")) else {
        return Container {
            gpu,
            ..Default::default()
        };
    };
    // Empty cgroup namespace paths are only the application boundary in a
    // real container. On a host, never attribute the machine root to one app.
    let path = Path::new(relative);
    if relative.is_empty()
        && !Path::new("/.dockerenv").exists()
        && !Path::new("/run/.containerenv").exists()
        || path
            .components()
            .any(|x| !matches!(x, std::path::Component::Normal(_)))
    {
        return Container {
            gpu,
            ..Default::default()
        };
    }
    let root = root.join(relative);
    Container {
        usage: field(&read(&root, "cpu.stat"), "usage_usec"),
        capacity: capacity(
            &read(&root, "cpu.max"),
            &read(&root, "cpuset.cpus.effective"),
        ),
        used: read(&root, "memory.current").trim().parse().ok(),
        limit: read(&root, "memory.max").trim().parse().ok(),
        gpu,
    }
}
fn application_percent(
    before: Option<(Instant, u64)>,
    after: Option<(Instant, u64)>,
) -> Option<f64> {
    let ((a, x), (b, y)) = before.zip(after)?;
    let dt = b.checked_duration_since(a)?;
    if dt.is_zero() {
        return None;
    }
    Some(y.checked_sub(x)? as f64 / (dt.as_secs_f64() * 10_000.0))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn host_is_never_a_container_counter() {
        let dir = tempfile::tempdir().unwrap();
        let other = tempfile::tempdir().unwrap();
        let p = dir.path();
        let l = other.path();
        for path in [p, l] {
            std::fs::write(path.join("stat"), "cpu 1 1 2 7 3 2 1 1 0 0\ncpu0 0\ncpu1 4").unwrap();
            std::fs::write(
                path.join("meminfo"),
                "MemTotal: 512 kB\nMemAvailable: 100 kB\n",
            )
            .unwrap();
            std::fs::write(path.join("loadavg"), "1.0 0.2 0.1 3/200 17\n").unwrap();
        }
        let incomplete = Host::sample(p, l);
        assert!(!incomplete.valid());
        assert_eq!(incomplete.cores, 2);
        assert_eq!(incomplete.cpu.unwrap().total, 18);
        assert_eq!(incomplete.ram, Some((512 * 1024, 100 * 1024)));
        std::fs::write(l.join("uptime"), "120.3 5.2").unwrap();
        let legacy = Host::sample(p, l);
        assert!(legacy.valid());
        assert_eq!(legacy.uptime, Some(120));
        std::fs::write(p.join("uptime"), "321.8 1.0").unwrap();
        assert_eq!(Host::sample(p, l).uptime, Some(321));
        assert!(numbers("4 NaN 5", 3).is_none());
        assert!(numbers("1 -8", 2).is_none());
    }
    #[test]
    fn counter_resets_and_capacity() {
        let before = Cpu {
            total: 1000,
            idle: 800,
            wait: 30,
            steal: 0,
        };
        let after = Cpu {
            total: 1200,
            idle: 900,
            wait: 50,
            steal: 10,
        };
        assert_eq!(after.percent(before), Some([40., 10., 5.]));
        assert_eq!(before.percent(after), None);
        assert_eq!(after.percent(after), None);
        assert_eq!(capacity("125000 100000", "0-7"), Some(1.25));
        assert_eq!(capacity("max 100000", "2,4-7"), Some(5.));
        assert_eq!(capacity("max 100000", ""), None);
        assert_eq!(capacity("max 100000", "2-5,4-7"), None);
        let sample = (Instant::now(), 100u64);
        assert_eq!(application_percent(None, Some(sample)), None);
        assert_eq!(
            application_percent(
                Some(sample),
                Some((sample.0 + Duration::from_secs(2), 3000100))
            ),
            Some(150.)
        );
    }
}
