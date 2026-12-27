//! If a route finishes before it needs any more bytes (e.g. denied access),
//! hyper may close HTTP/1 after a partial body. Tell the client up front
//! instead of letting it send the next mutation to a discarded connection.
//! Never buffer an upload or wait on an unauthenticated sender.
use axum::{
    body::{Body, Bytes},
    extract::Request,
    http::{HeaderValue, StatusCode, Version, header},
    middleware::Next,
    response::Response,
};
use http_body::{Body as HttpBody, Frame, SizeHint};
use std::{
    pin::Pin,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    task::{Context, Poll},
};

struct Incoming {
    inner: Body,
    complete: Arc<AtomicBool>,
}

impl HttpBody for Incoming {
    type Data = Bytes;
    type Error = axum::Error;

    fn poll_frame(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
    ) -> Poll<Option<Result<Frame<Bytes>, Self::Error>>> {
        let frame = Pin::new(&mut self.inner).poll_frame(cx);
        if matches!(frame, Poll::Ready(None))
            || (matches!(frame, Poll::Ready(Some(Ok(_)))) && self.inner.is_end_stream())
        {
            self.complete.store(true, Ordering::Relaxed);
        }
        frame
    }

    fn is_end_stream(&self) -> bool {
        self.inner.is_end_stream()
    }
    fn size_hint(&self) -> SizeHint {
        self.inner.size_hint()
    }
}

pub(crate) async fn dispatch(req: Request, next: Next) -> Response {
    if !matches!(req.version(), Version::HTTP_10 | Version::HTTP_11) || req.body().is_end_stream() {
        return next.run(req).await;
    }
    let complete = Arc::new(AtomicBool::new(false));
    let req = req.map(|inner| {
        Body::new(Incoming {
            inner,
            complete: complete.clone(),
        })
    });
    let mut reply = next.run(req).await;
    if reply.status() != StatusCode::SWITCHING_PROTOCOLS && !complete.load(Ordering::Relaxed) {
        reply
            .headers_mut()
            .insert(header::CONNECTION, HeaderValue::from_static("close"));
    }
    reply
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{Router, routing::post};
    use tower::ServiceExt;
    async fn attempt(version: Version, body: Body, path: &str) -> Response {
        Router::new()
            .route(
                "/accepted",
                post(|_: Bytes| async { StatusCode::NO_CONTENT }),
            )
            .route("/denied", post(|| async { StatusCode::FORBIDDEN }))
            .layer(axum::middleware::from_fn(dispatch))
            .oneshot(
                Request::builder()
                    .method("POST")
                    .version(version)
                    .uri(path)
                    .body(body)
                    .unwrap(),
            )
            .await
            .unwrap()
    }
    #[tokio::test]
    async fn only_incomplete_http_one_bodies_close_the_connection() {
        let denied = attempt(Version::HTTP_11, Body::from("{}"), "/denied").await;
        assert_eq!(denied.status(), StatusCode::FORBIDDEN);
        assert_eq!(denied.headers()[header::CONNECTION], "close");
        let ok = attempt(Version::HTTP_11, Body::from("{}"), "/accepted").await;
        assert_eq!(ok.status(), StatusCode::NO_CONTENT);
        for reply in [
            ok,
            attempt(Version::HTTP_11, Body::empty(), "/denied").await,
            attempt(Version::HTTP_2, Body::from("{}"), "/denied").await,
        ] {
            assert!(!reply.headers().contains_key(header::CONNECTION));
        }
    }
}
