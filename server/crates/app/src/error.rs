use astering_identity::AuthError;
use axum::{
    Json,
    http::{StatusCode, header},
    response::{IntoResponse, Response},
};
use serde_json::json;

pub type Result<T> = std::result::Result<T, Problem>;
#[derive(Debug)]
pub enum Problem {
    Auth(AuthError),
    Request(StatusCode, u32, &'static str),
}
impl Problem {
    pub fn denied() -> Self {
        Self::Request(StatusCode::FORBIDDEN, 1, "You're not allowed to do this.")
    }
    /// The old single-object reader returns a bare 403. Collection and
    /// mutation errors carry their own numeric codes, which clients use.
    pub fn read_denied() -> Self {
        Self::Request(StatusCode::FORBIDDEN, 0, "Forbidden")
    }
    pub fn on_read(self) -> Self {
        match self {
            Self::Request(StatusCode::FORBIDDEN, 1, _) => Self::read_denied(),
            error => error,
        }
    }
    pub fn no_task() -> Self {
        Self::Request(StatusCode::NOT_FOUND, 4002, "This task does not exist")
    }
    pub fn no_view() -> Self {
        Self::Request(
            StatusCode::NOT_FOUND,
            3014,
            "This project view does not exist.",
        )
    }
    pub fn no_bucket() -> Self {
        Self::Request(StatusCode::NOT_FOUND, 10001, "This bucket does not exist.")
    }
    pub fn unchanged() -> Self {
        Self::Request(StatusCode::NOT_MODIFIED, 0, "Not modified")
    }
    pub fn invalid() -> Self {
        Self::Request(StatusCode::UNPROCESSABLE_ENTITY, 0, "validation failed")
    }
    pub fn unsupported() -> Self {
        Self::Request(
            StatusCode::NOT_IMPLEMENTED,
            0,
            "Operation unavailable in this build.",
        )
    }
    pub fn conflict() -> Self {
        Self::Request(
            StatusCode::CONFLICT,
            0,
            "Resource changed. Reload and retry.",
        )
    }
}
impl From<AuthError> for Problem {
    fn from(v: AuthError) -> Self {
        Self::Auth(v)
    }
}
impl From<sqlx::Error> for Problem {
    fn from(v: sqlx::Error) -> Self {
        if let Some(e) = v.as_database_error() {
            let code = e.code().unwrap_or_default();
            tracing::event!(name:"Database request failed",tracing::Level::WARN,{sqlstate=%code});
            if matches!(code.as_ref(), "23505" | "40001" | "40P01" | "55P03") {
                return Self::conflict();
            }
        } else {
            tracing::event!(name:"Storage operation failed",tracing::Level::WARN,{});
        }
        Self::Request(
            StatusCode::INTERNAL_SERVER_ERROR,
            0,
            "Database operation failed.",
        )
    }
}
impl IntoResponse for Problem {
    fn into_response(self) -> Response {
        match self {
            Self::Auth(err) => err.into_response(),
            Self::Request(StatusCode::NOT_MODIFIED, ..) => StatusCode::NOT_MODIFIED.into_response(),
            Self::Request(status, code, message) => {
                let mut problem = json!({"status":status.as_u16(),"title":status.canonical_reason().unwrap_or("Error"),"detail":message});
                if code != 0 {
                    problem["code"] = code.into();
                }
                (
                    status,
                    [(header::CONTENT_TYPE, "application/problem+json")],
                    Json(problem),
                )
                    .into_response()
            }
        }
    }
}
