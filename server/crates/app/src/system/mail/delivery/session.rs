//! One idling relay per account queue. No reuse after credential rotation,
//! expiry, an unsuccessful SMTP step or a delivery with uncertain outcome.
use super::{Runtime, valid_address};
use mail_send::{Credentials, SmtpClient, SmtpClientBuilder, mail_builder::MessageBuilder};
use smtp_proto::{AUTH_CRAM_MD5, AUTH_LOGIN, AUTH_PLAIN};
use std::time::Duration;
use tokio::{
    io::{AsyncRead, AsyncWrite},
    time::{Instant, timeout},
};

trait Wire: AsyncRead + AsyncWrite + Unpin + Send {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send> Wire for T {}
type Client = SmtpClient<Box<dyn Wire>>;

fn erased<T: Wire + 'static>(connection: SmtpClient<T>) -> Client {
    SmtpClient {
        stream: Box::new(connection.stream),
        timeout: connection.timeout,
    }
}

async fn connect(c: &Runtime) -> Result<Client, &'static str> {
    let implicit = c.tls_mode == "tls" || c.tls_mode == "auto" && c.port == 465;
    let mut builder = SmtpClientBuilder::new(c.host.as_str(), c.port)
        .map_err(|_| "configuration")?
        .implicit_tls(implicit)
        .say_ehlo(false)
        .helo_host("astering.local")
        .timeout(Duration::from_secs(12));
    if c.skip_tls_verify {
        builder = builder.allow_invalid_certs()
    }
    // Permit plaintext only for an explicitly local relay without credentials.
    if c.tls_mode == "auto" && c.auth_type == "none" && !implicit && c.host == "127.0.0.1" {
        let mut relay = builder.connect_plain().await.map_err(|_| "connect")?;
        relay.ehlo("astering.local").await.map_err(|_| "ehlo")?;
        return Ok(erased(relay));
    }
    let mut server = builder.connect().await.map_err(|error| match error {
        mail_send::Error::Tls(_) => "tls",
        _ => "secure connection",
    })?;
    let mut caps = server.ehlo("astering.local").await.map_err(|_| "ehlo")?;
    if c.auth_type != "none" {
        let selected = match c.auth_type.as_str() {
            "plain" => AUTH_PLAIN,
            "login" => AUTH_LOGIN,
            "cram-md5" => AUTH_CRAM_MD5,
            _ => return Err("authentication mode"),
        };
        caps.auth_mechanisms &= selected;
        if caps.auth_mechanisms == 0 || c.username.is_empty() || c.password.is_empty() {
            return Err("authentication settings");
        }
        let creds = Credentials::Plain {
            username: c.username.as_str(),
            secret: c.password.as_str(),
        };
        server
            .authenticate(&creds, &caps)
            .await
            .map_err(|_| "authentication")?;
    }
    Ok(erased(server))
}

pub(super) async fn check(c: &Runtime) -> Result<(), &'static str> {
    if !c.enabled {
        return Err("disabled");
    }
    let client = connect(c).await?;
    let _ = timeout(Duration::from_secs(1), client.quit()).await;
    Ok(())
}

pub(super) struct Idle {
    config: Runtime,
    client: Client,
    pub(super) expires: Instant,
}

impl Idle {
    pub(super) async fn close(self) {
        let _ = timeout(Duration::from_secs(1), self.client.quit()).await;
    }
}

pub(super) async fn deliver(
    c: Runtime,
    cached: Option<Idle>,
    recipient: &str,
    subject: &'static str,
    text: &str,
    lifetime: Duration,
) -> Result<Option<Idle>, &'static str> {
    if !c.enabled {
        return Err("disabled");
    }
    if !valid_address(recipient)
        || !valid_address(&c.from_email)
        || c.host.is_empty()
        || c.host.chars().any(char::is_control)
    {
        return Err("address");
    }
    let message = MessageBuilder::new()
        .from(("Astering", c.from_email.as_str()))
        .to(recipient)
        .subject(format!("[Astering] {subject}"))
        .text_body(text);

    let mut client = match cached {
        Some(mut old) => {
            let ready = old.config == c
                && Instant::now() < old.expires
                && matches!(
                    timeout(Duration::from_secs(2), old.client.noop()).await,
                    Ok(Ok(()))
                );
            if ready {
                old.client
            } else {
                drop(old);
                connect(&c).await?
            }
        }
        None => connect(&c).await?,
    };
    // DATA may be accepted even if the response is lost. Never retry send().
    client.send(message).await.map_err(|_| "delivery")?;
    let next = Idle {
        config: c,
        client,
        expires: Instant::now() + lifetime,
    };
    if lifetime.is_zero() {
        next.close().await;
        Ok(None)
    } else {
        Ok(Some(next))
    }
}
