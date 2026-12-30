use super::*;
use std::io::Cursor;
const ROOT: &str = "https://images.example.test/subdir///";
const EXPECTED: &str =
    "https://images.example.test/subdir/avatar/114923b9fb021fb0d8efacca0ac812eb?s=32&d=mp";
const MAIL: &str = "Guest@example.TEST";
#[derive(Default)]
struct Fake(Mutex<Vec<String>>);

#[async_trait]
impl Source for Fake {
    async fn get(&self, url: Url) -> Option<Vec<u8>> {
        self.0.lock().unwrap().push(url.to_string());
        tokio::time::sleep(Duration::from_millis(10)).await;
        let mut jpg = Cursor::new(Vec::new());
        image::DynamicImage::new_rgb8(48, 24)
            .write_to(&mut jpg, image::ImageFormat::Jpeg)
            .unwrap();
        let mut bytes = jpg.into_inner();
        bytes.extend_from_slice(b"never disclose metadata");
        Some(bytes)
    }
}
#[test]
fn base_restrictions() {
    for bad in [
        "http://images.example.test",
        "https://127.0.0.1:8000",
        "https://user:pass@images.example.test",
        "data:abc",
        "https://a.example.test/path?k=one",
        "https://a.example.test/path#one",
        "https://x.test/\r/path",
    ] {
        assert!(Provider::new(bad, Duration::ZERO, Arc::new(Fake::default())).is_err());
    }
}
#[tokio::test]
async fn private_raster_user_and_size_scoped_cached() {
    let root = tempfile::tempdir().unwrap();
    let store = Store::new(
        root.path().to_owned(),
        "https://test.example/",
        "synthetic-64-character-application-secret-which-has-no-external-purpose",
        Default::default(),
    )
    .unwrap();
    let upstream = Arc::new(Fake::default());
    let provider = Provider::new(ROOT, Duration::from_secs(60), upstream.clone()).unwrap();
    let pp = || provider.picture(&store, 82, MAIL, 32);
    let (a, b, c) = tokio::join!(pp(), pp(), pp());
    assert_eq!(a, b);
    assert_eq!(a, c);
    let png = a.unwrap();
    assert_eq!(png.mime, "image/png");
    assert!(png.data.starts_with(b"\x89PNG"));
    assert!(!png.data.windows(5).any(|s| s == b"never"));
    let image = image::load_from_memory(&png.data).unwrap();
    assert_eq!((image.width(), image.height()), (32, 16));
    assert_eq!(
        provider.picture(&store, 82, "guest@example.test", 32).await,
        Some(png)
    );
    assert_eq!(upstream.0.lock().unwrap().as_slice(), [EXPECTED]);
    assert!(provider.picture(&store, 83, MAIL, 32).await.is_some());
    assert!(provider.picture(&store, 82, MAIL, 64).await.is_some());
    assert!(
        provider
            .picture(&store, 82, "changed@example.test", 32)
            .await
            .is_some()
    );
    assert_eq!(upstream.0.lock().unwrap().len(), 4);
    let zero = Provider::new(ROOT, Duration::ZERO, upstream.clone()).unwrap();
    for _ in 0..2 {
        assert!(zero.picture(&store, 82, MAIL, 32).await.is_some())
    }
    assert_eq!(upstream.0.lock().unwrap().len(), 6);
    assert!(
        images::external_avatar(&store, b"<svg></svg>".to_vec(), 32)
            .await
            .is_err()
    );
}
