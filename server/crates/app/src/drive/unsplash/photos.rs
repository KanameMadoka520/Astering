use super::*;
use source::{Gateway, NOT_FOUND, Payload, UPSTREAM};
use std::collections::VecDeque;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use url::Url;

#[derive(Deserialize)]
struct Identity {
    username: String,
    name: String,
}
#[derive(Deserialize)]
struct Locations {
    raw: String,
}
#[derive(Deserialize, Default)]
struct Links {
    download_location: Option<String>,
}
#[derive(Deserialize)]
struct Item {
    id: String,
    urls: Locations,
    #[serde(default)]
    links: Links,
    user: Identity,
    blur_hash: Option<String>,
}
#[derive(Deserialize)]
struct Results {
    results: Vec<Item>,
    total_pages: Option<i64>,
}

#[derive(Clone)]
pub(super) struct Photo {
    pub id: String,
    pub author: String,
    pub author_name: String,
    pub blur: String,
    url: Url,
    pub download: Option<Url>,
}
impl Photo {
    fn parse(item: Item) -> Result<Self> {
        if !source::id(&item.id, 50)
            || !source::id(&item.user.username, 120)
            || item.user.name.len() > 512
            || item.user.name.chars().any(char::is_control)
        {
            return Err(UPSTREAM);
        }
        let blur = item.blur_hash.unwrap_or_default();
        if blur.len() > 200 || !blur.bytes().all(|c| c.is_ascii_graphic()) {
            return Err(UPSTREAM);
        }
        let download = item
            .links
            .download_location
            .as_deref()
            .map(|d| source::download(d, &item.id))
            .transpose()?;
        Ok(Self {
            id: item.id,
            url: source::image(&item.urls.raw)?,
            download,
            author: item.user.username,
            author_name: item.user.name,
            blur,
        })
    }
    pub(super) fn response(&self) -> Value {
        json!({"id":self.id,"url":self.url.path().trim_start_matches('/'),"blur_hash":self.blur,
            "info":{"unsplash_id":self.id,"author":self.author,"author_name":self.author_name}})
    }
}
pub(super) enum Kind {
    Image,
    Thumbnail,
    Background,
}

#[derive(Clone)]
pub(super) struct SearchPage {
    pub items: Vec<Photo>,
    pub more: bool,
}

// Only public metadata and the wallpaper feed are shared across users.
// Search terms, credentials and binary data are never added to this cache.
#[derive(Default)]
struct Cache {
    items: VecDeque<(Instant, Photo)>,
    pages: VecDeque<(Instant, i64, SearchPage)>,
}
impl Cache {
    fn remember(&mut self, photo: &Photo) {
        self.items.retain(|(_, p)| p.id != photo.id);
        self.items.push_front((Instant::now(), photo.clone()));
        self.items.truncate(256);
    }
}
pub(in crate::drive) struct Provider {
    pub(super) gateway: Gateway,
    cache: Mutex<Cache>,
}
impl Provider {
    pub(in crate::drive) fn configured(
        enabled: bool,
        providers: crate::Providers,
    ) -> std::result::Result<Option<Self>, &'static str> {
        if !enabled
            || !setting("BACKGROUNDS_PROVIDERS_UNSPLASH_ENABLED")
                .unwrap_or_else(|| "false".into())
                .parse::<bool>()
                .map_err(|_| "Invalid backgrounds.providers.unsplash.enabled")?
        {
            return Ok(None);
        }
        let token = zeroize::Zeroizing::new(
            setting("BACKGROUNDS_PROVIDERS_UNSPLASH_ACCESSTOKEN")
                .ok_or("Missing Unsplash access token")?,
        );
        let application = setting("BACKGROUNDS_PROVIDERS_UNSPLASH_APPLICATIONID")
            .ok_or("Missing Unsplash application ID")?;
        Ok(Some(Self::new(Gateway::new(
            application,
            &token,
            Arc::new(source::Http(providers)),
        )?)))
    }
    pub(super) fn new(gateway: Gateway) -> Self {
        Self {
            gateway,
            cache: Mutex::default(),
        }
    }
    pub(in crate::drive) fn viewed(&self, id: &str) {
        self.gateway.viewed(id)
    }
    pub(super) async fn search(&self, term: &str, page: i64) -> Result<SearchPage> {
        if page <= 0 || term.len() > 512 || term.chars().any(char::is_control) {
            return Err(Problem::invalid());
        }
        let mut url = if term.is_empty() {
            if let Some((_, _, photos)) = self
                .cache
                .lock()
                .map_err(|_| STORAGE)?
                .pages
                .iter()
                .find(|(t, p, _)| *p == page && t.elapsed() < Duration::from_secs(3600))
            {
                return Ok(photos.clone());
            }
            let mut url = source::api("topics/wallpapers/photos")?;
            url.query_pairs_mut().append_pair("order_by", "latest");
            url
        } else {
            let mut url = source::api("search/photos")?;
            url.query_pairs_mut().append_pair("query", term);
            url
        };
        url.query_pairs_mut()
            .append_pair("page", &page.to_string())
            .append_pair("per_page", "25");
        let body = self.gateway.get(url, MIB).await?;
        let (results, pages) = if term.is_empty() {
            (
                serde_json::from_slice::<Vec<Item>>(body.as_ref()).map_err(|_| UPSTREAM)?,
                None,
            )
        } else {
            let response =
                serde_json::from_slice::<Results>(body.as_ref()).map_err(|_| UPSTREAM)?;
            (response.results, response.total_pages)
        };
        let count = results.len();
        let photos: Vec<_> = results
            .into_iter()
            .take(25)
            .filter_map(|raw| Photo::parse(raw).ok())
            .collect();
        if count > 0 && photos.is_empty() {
            return Err(UPSTREAM);
        }
        let mut cache = self.cache.lock().map_err(|_| STORAGE)?;
        for p in &photos {
            cache.remember(p)
        }
        // A wallpaper feed returns an array only. Full pages allow a further
        // request, while a search response may supply its actual page count.
        let result = SearchPage {
            items: photos,
            more: count > 0 && pages.map_or(count >= 25, |n| page < n),
        };
        if term.is_empty() {
            cache.pages.retain(|(_, n, _)| *n != page);
            cache
                .pages
                .push_front((Instant::now(), page, result.clone()));
            cache.pages.truncate(4);
        }
        Ok(result)
    }
    pub(super) async fn lookup(&self, id: &str, for_download: bool) -> Result<Photo> {
        if !source::id(id, 50) {
            return Err(Problem::invalid());
        }
        if let Some((_, photo)) =
            self.cache
                .lock()
                .map_err(|_| STORAGE)?
                .items
                .iter()
                .find(|(t, p)| {
                    p.id == id
                        && (!for_download || p.download.is_some())
                        && t.elapsed() < Duration::from_secs(600)
                })
        {
            return Ok(photo.clone());
        }
        let body = self
            .gateway
            .get(source::api(&format!("photos/{id}"))?, 256 * 1024)
            .await?;
        let photo = Photo::parse(serde_json::from_slice(body.as_ref()).map_err(|_| UPSTREAM)?)?;
        if photo.id != id {
            return Err(NOT_FOUND);
        }
        self.cache.lock().map_err(|_| STORAGE)?.remember(&photo);
        Ok(photo)
    }
    pub(super) async fn jpeg(&self, p: &Photo, kind: Kind, limit: usize) -> Result<Payload> {
        let mut url = p.url.clone();
        let options = match kind {
            Kind::Image => &[][..],
            Kind::Thumbnail => &[
                ("w", "200"),
                ("q", "80"),
                ("crop", "entropy"),
                ("cs", "tinysrgb"),
                ("fit", "max"),
            ][..],
            Kind::Background => &[("h", "3840"), ("q", "80")][..],
        };
        url.query_pairs_mut()
            .append_pair("fm", "jpg")
            .extend_pairs(options);
        let data = self.gateway.get(url, limit.min(32 * MIB)).await?;
        if blob::mime(data.as_ref()) != "image/jpeg" || !data.as_ref().ends_with(&[0xff, 0xd9]) {
            return Err(UPSTREAM);
        }
        Ok(data)
    }
}
