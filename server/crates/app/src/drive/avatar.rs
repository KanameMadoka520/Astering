//! Avatars are visible to signed-in users. Never return the original file or
//! metadata through this route. Unknown usernames have the same silhouette.
use super::*;
use axum::{extract::Multipart, http::header, response::IntoResponse};
use sha2::{Digest, Sha256};

fn edge(query: Option<&str>, max: u32, legacy: bool) -> Result<u32> {
    let raw = url::form_urlencoded::parse(query.unwrap_or_default().as_bytes())
        .find(|(key, _)| key == "size")
        .map(|(_, value)| value);
    let wanted = match raw.as_deref() {
        None | Some("") => 250,
        Some(value) => match value.parse::<i64>() {
            Ok(n) if n > 0 => n,
            Ok(_) if legacy => 250,
            Err(_) if legacy => {
                return Err(Problem::Request(
                    StatusCode::BAD_REQUEST,
                    2004,
                    "Invalid size parameter",
                ));
            }
            _ => return Err(Problem::invalid()),
        },
    };
    Ok([16, 32, 48, 64, 128, 256, 512, 1024]
        .into_iter()
        .find(|&v| i64::from(v) >= wanted)
        .unwrap_or(max)
        .min(max))
}

#[derive(sqlx::FromRow)]
struct User {
    id: i64,
    display: String,
    provider: String,
    bot: bool,
    avatar: i64,
    address: Option<String>,
}

pub(super) async fn upload(
    State(app): State<Application>,
    actor: Actor,
    headers: HeaderMap,
    form: Multipart,
) -> Result<Json<Value>> {
    let (mut stage, _) = upload::picture(&app, form, &headers, images::Use::Avatar).await?;
    let mut tx = app.0.pool.begin().await?;
    sqlx::query("SELECT id FROM users WHERE id=$1 FOR UPDATE")
        .bind(actor.id())
        .execute(&mut *tx)
        .await?;
    actor.0.revalidate(&mut tx).await?;
    stage
        .save(&mut tx, actor.id(), upload::Origin::Avatar)
        .await?;
    sqlx::query(
        "UPDATE users SET avatar_provider='upload',avatar_file_id=$2,updated=$3 WHERE id=$1",
    )
    .bind(actor.id())
    .bind(stage.file.id)
    .bind(Utc::now().naive_utc())
    .execute(&mut *tx)
    .await?;
    blob::commit_files(tx, || stage.pending.commit()).await?;
    Ok(app.envelope(
        "Message",
        json!({"message":"Avatar was uploaded successfully."}),
    ))
}

pub(super) async fn get_avatar(
    State(app): State<Application>,
    actor: AccountActor,
    Path(username): Path<String>,
    axum::extract::RawQuery(query): axum::extract::RawQuery,
    legacy: Option<axum::Extension<crate::legacy::AvatarRead>>,
    headers: HeaderMap,
) -> Result<Response> {
    let edge = edge(query.as_deref(), app.0.drive.avatar_size, legacy.is_some())?;
    let service = app.0.drive.gravatar.as_ref();
    let mut res = serve(&app, &actor, &username, edge, headers).await?;
    let capability = if service.is_some() { "enabled" } else { "off" };
    res.headers_mut().insert(
        "x-astering-gravatar",
        axum::http::HeaderValue::from_static(capability),
    );
    Ok(res)
}

async fn serve(
    app: &Application,
    actor: &AccountActor,
    username: &str,
    edge: u32,
    headers: HeaderMap,
) -> Result<Response> {
    let service = app.0.drive.gravatar.as_ref();
    let user=sqlx::query_as::<_,User>("SELECT id,COALESCE(NULLIF(name,''),username) display,
        COALESCE(avatar_provider,'') provider,COALESCE(bot_owner_id,0)>0 bot,COALESCE(avatar_file_id,0) avatar,
        CASE WHEN $2 AND avatar_provider='gravatar' AND status=0 AND COALESCE(bot_owner_id,0)=0
        THEN NULLIF(email,'') END address
        FROM users WHERE username=$1").bind(username).bind(service.is_some()).fetch_optional(&app.0.pool).await?;
    if let Some(u) = &user
        && let Some(provider) = service
        && let Some(addr) = u.address.as_deref()
    {
        // Do not keep a connection or a user lock while waiting for the
        // remote service. Recheck both the caller and the selection after I/O.
        let image = provider.picture(&app.0.drive, u.id, addr, edge).await;
        let mut db = app.0.pool.acquire().await?;
        actor.revalidate(&mut db).await?;
        if let Some(image)=image && sqlx::query_scalar::<_,bool>("SELECT EXISTS(SELECT 1 FROM users
           WHERE id=$1 AND username=$2 AND email=$3 AND avatar_provider='gravatar' AND status=0 AND COALESCE(bot_owner_id,0)=0)")
            .bind(u.id).bind(username).bind(addr).fetch_one(&mut *db).await?{
            let tag=format!("user-v2-{:x}",Sha256::digest(&image.data));
            return Ok(blob::image_response(&headers,&tag,image.mime,image.data.into_response()));
        }
    }
    if let Some(u) = &user
        && !u.bot
        && u.avatar > 0
        && matches!(u.provider.as_str(), "upload" | "ldap" | "openid")
    {
        let file=sqlx::query_as::<_,File>("SELECT f.id,f.name,COALESCE(f.mime,'') mime,f.size,f.created
            FROM users u JOIN files f ON f.id=u.avatar_file_id LEFT JOIN drive_files d ON d.file_id=f.id
            WHERE u.id=$1 AND f.id=$2 AND u.avatar_provider=$3 AND NOT COALESCE(d.purging,false)")
            .bind(u.id).bind(u.avatar).bind(&u.provider).fetch_optional(&app.0.pool).await?;
        if let Some(item) = file {
            return images::avatar(&app.0.drive, item, edge, headers).await;
        }
    }
    let svg = illustration(user.as_ref(), edge);
    let tag = format!("user-v1-{:x}", Sha256::digest(svg.as_bytes()));
    let response = (
        [(
            header::CONTENT_SECURITY_POLICY,
            "default-src 'none'; sandbox",
        )],
        svg,
    )
        .into_response();
    Ok(blob::image_response(
        &headers,
        &tag,
        "image/svg+xml",
        response,
    ))
}

fn illustration(user: Option<&User>, size: u32) -> String {
    let inner=match user{
        Some(u) if u.bot||u.provider=="marble"=>marble(u.id,u.bot),
        Some(u) if u.provider=="initials"=>{
            // The sole variable text character is encoded as an XML entity.
            let initial=u.display.to_uppercase().chars().next().filter(|c|!c.is_control()).unwrap_or('?');
            let (bg,fg)=[("#e0f8d9","#005f00"),("#e3f5f8","#00548c"),("#faeefb","#822198"),
                ("#f1efff","#5d26cd"),("#ffecf0","#9f0850"),("#ffefe4","#9b2200")][u.id.rem_euclid(6) as usize];
            format!(r#"<rect width="100" height="100" fill="{bg}"/><text x="50" y="50" text-anchor="middle" dominant-baseline="central" font-family="sans-serif" font-size="50" fill="{fg}">&#{};</text>"#,initial as u32)
        }
        _=>r##"<g fill="#ccc"><circle cx="50" cy="33" r="20"/><path d="M12 88C12 48 88 48 88 88Z"/></g>"##.into(),
    };
    format!(
        r#"<svg xmlns="http://www.w3.org/2000/svg" width="{size}" height="{size}" viewBox="0 0 100 100">{inner}</svg>"#
    )
}

fn marble(id: i64, bot: bool) -> String {
    let palette = if bot {
        ["#3B82F6", "#06B6D4", "#8B5CF6", "#14B8A6", "#6366F1"]
    } else {
        ["#A3A948", "#EDB92E", "#F85931", "#CE1836", "#009989"]
    };
    let i = id.rem_euclid(5) as usize;
    let (base, top, bottom) = (palette[i], palette[(i + 1) % 5], palette[(i + 2) % 5]);
    let angle = id.rem_euclid(360);
    format!(
        r##"<defs><clipPath id="round"><circle cx="50" cy="50" r="50"/></clipPath><filter id="soft"><feGaussianBlur stdDeviation="9"/></filter></defs>
    <g clip-path="url(#round)"><rect width="100" height="100" fill="{base}"/>
    <g transform="rotate({angle} 50 50)" filter="url(#soft)">
    <path d="M15 -15H110V68L60 42Z" fill="{top}"/>
    <path d="M-5 5L49 74L100 50V118H-5Z" fill="{bottom}"/></g></g>"##
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bounded_avatar_size_and_xml() {
        assert_eq!(edge(Some("size=22"), 64, false).unwrap(), 32);
        assert_eq!(edge(None, 1024, false).unwrap(), 256);
        assert_eq!(edge(Some("size=4294967296"), 512, false).unwrap(), 512);
        for value in ["size=0", "size=-1"] {
            assert!(edge(Some(value), 512, false).is_err());
            assert_eq!(edge(Some(value), 512, true).unwrap(), 256);
        }
        for legacy in [true, false] {
            assert!(edge(Some("size=bad"), 512, legacy).is_err());
        }
        let u = User {
            id: 1,
            display: "<markup>".into(),
            provider: "initials".into(),
            avatar: 0,
            address: None,
            bot: false,
        };
        let svg = illustration(Some(&u), 64);
        assert!(svg.contains("&#60;"));
        assert!(!svg.contains("<markup"));
    }
}
