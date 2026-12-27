use axum::{
    Json,
    extract::{State, rejection::JsonRejection},
    http::{HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
};
use serde_json::json;
use std::fmt;

use crate::{Api, no_store, throttle};

#[derive(Debug, Copy, Clone, PartialEq, Eq)]
pub struct AuthError {
    pub status: StatusCode,
    pub code: u32,
    pub message: &'static str,
    limit: Option<throttle::Status>,
}

impl AuthError {
    pub(crate) const UNLISTED: Self = Self::new(StatusCode::NOT_FOUND, 0, "Not Found");
    pub(crate) const fn new(status: StatusCode, code: u32, message: &'static str) -> Self {
        Self {
            status,
            code,
            message,
            limit: None,
        }
    }

    pub(crate) fn with_limit(mut self, status: throttle::Status) -> Self {
        self.limit = Some(status);
        self
    }

    pub const TOKEN: Self = Self::new(
        StatusCode::UNAUTHORIZED,
        11,
        "missing, malformed, expired or otherwise invalid token provided",
    );
    pub const INTERNAL: Self = Self::new(
        StatusCode::INTERNAL_SERVER_ERROR,
        0,
        "Internal Server Error",
    );
    pub const CONFIG: Self = Self::new(
        StatusCode::INTERNAL_SERVER_ERROR,
        0,
        "Invalid authentication configuration",
    );
    pub(crate) const REQUIRED: Self = Self::new(
        StatusCode::BAD_REQUEST,
        1004,
        "Please specify a username and a password.",
    );
    pub(crate) const PASSWORD: Self =
        Self::new(StatusCode::FORBIDDEN, 1011, "Wrong username or password.");
    pub(crate) const PENDING: Self = Self::new(
        StatusCode::PRECONDITION_FAILED,
        1012,
        "Please confirm your email address.",
    );
    pub(crate) const TOTP: Self = Self::new(
        StatusCode::PRECONDITION_FAILED,
        1017,
        "Invalid totp passcode.",
    );
    pub(crate) const TOTP_USED: Self = Self::new(
        StatusCode::PRECONDITION_FAILED,
        1039,
        "This totp passcode has already been used.",
    );
    pub(crate) const DISABLED: Self = Self::new(
        StatusCode::PRECONDITION_FAILED,
        1020,
        "This account is disabled. Check your emails or ask your administrator.",
    );
    pub(crate) const LOCKED: Self = Self::new(
        StatusCode::PRECONDITION_FAILED,
        1040,
        "This account is locked due to too many failed login attempts. You can reset your password to unlock it.",
    );
    pub(crate) const EXTERNAL: Self = Self::new(
        StatusCode::PRECONDITION_FAILED,
        1021,
        "This account is managed by a third-party authentication provider.",
    );
    pub(crate) const BOT: Self = Self::new(
        StatusCode::PRECONDITION_FAILED,
        1031,
        "This account is a bot and cannot log in interactively.",
    );
    pub(crate) const MISSING_SESSION: Self =
        Self::new(StatusCode::NOT_FOUND, 16001, "The session does not exist.");
    pub(crate) const REFRESH: Self = Self::new(
        StatusCode::UNAUTHORIZED,
        16002,
        "Invalid or expired refresh token.",
    );
    pub(crate) const EXPIRED: Self = Self::new(StatusCode::UNAUTHORIZED, 16003, "Session expired.");
    pub(crate) const ROTATED: Self = Self::new(
        StatusCode::UNAUTHORIZED,
        16004,
        "Refresh token already used.",
    );
    pub(crate) const NO_REFRESH: Self = Self::new(
        StatusCode::UNAUTHORIZED,
        16005,
        "No refresh token provided.",
    );
    pub(crate) const FORBIDDEN: Self = Self::new(StatusCode::FORBIDDEN, 0, "Forbidden");
    pub(crate) const DEVICE: Self = Self::new(
        StatusCode::FORBIDDEN,
        0,
        "device_account_same_origin_required",
    );
    pub(crate) const DEVICE_FULL: Self = Self::new(StatusCode::CONFLICT, 0, "device_account_limit");
    pub(crate) const VALIDATION: Self =
        Self::new(StatusCode::UNPROCESSABLE_ENTITY, 0, "validation failed");
    pub(crate) const RATE: Self = Self::new(StatusCode::TOO_MANY_REQUESTS, 0, "Too Many Requests");

    pub(crate) fn check_status(status: i32) -> Result<(), Self> {
        match status {
            0 => Ok(()),
            1 => Err(Self::PENDING),
            3 => Err(Self::LOCKED),
            _ => Err(Self::DISABLED),
        }
    }

    fn body(self, api: Option<&Api>) -> Response {
        // Echo authenticates before invoking the v2 handler. Keep this envelope
        // for the existing client's 401 + code 11 refresh coordinator.
        // Routes hidden by a deployment switch or licence were unmatched in .81.
        let legacy = self == Self::TOKEN || self == Self::UNLISTED || api.is_some_and(|a| a.legacy);
        let mut json = if legacy {
            json!({"message": self.message})
        } else {
            json!({"title":self.status.canonical_reason().unwrap_or("Error"),
                   "status":self.status.as_u16(),"detail":self.message})
        };
        if !legacy && let Some(a) = api {
            json["$schema"] = a.schema("VikunjaErrorModel").into();
        }
        if self.code != 0 {
            json["code"] = self.code.into();
        }
        let mut out = (self.status, Json(json)).into_response();
        if !legacy {
            out.headers_mut().insert(
                header::CONTENT_TYPE,
                HeaderValue::from_static("application/problem+json"),
            );
        }
        no_store(&mut out);
        out
    }
}

impl fmt::Display for AuthError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.message)
    }
}

impl std::error::Error for AuthError {}

impl From<sqlx::Error> for AuthError {
    fn from(_: sqlx::Error) -> Self {
        Self::INTERNAL
    }
}

impl From<JsonRejection> for AuthError {
    fn from(error: JsonRejection) -> Self {
        // A JSON parser error can quote the submitted password or passcode.
        Self::new(error.status(), 0, "Invalid request body.")
    }
}

impl IntoResponse for AuthError {
    fn into_response(self) -> Response {
        let mut out = self.body(None);
        if let Some(limit) = self.limit {
            limit.annotate_denial(&mut out);
        }
        out.extensions_mut().insert(self);
        out
    }
}

pub(super) async fn render(State(api): State<Api>, mut response: Response) -> Response {
    if let Some(problem) = response.extensions_mut().remove::<AuthError>() {
        let mut rendered = problem.body(Some(&api));
        for (key, value) in response.headers() {
            if key == header::SET_COOKIE
                || key.as_str().starts_with("x-ratelimit-")
                || key == header::RETRY_AFTER
            {
                rendered.headers_mut().append(key.clone(), value.clone());
            }
        }
        return rendered;
    }
    no_store(&mut response);
    response
}
