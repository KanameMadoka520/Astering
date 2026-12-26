//! File transcription over provider-specific sockets. Ignore interim guesses
//! on disconnect, and reject premature provider completion before final PCM.
use super::*;
use flate2::{Compression, read::GzDecoder, write::GzEncoder};
use std::io::{Read, Write};

fn volc_encode(kind: u8, codec: u8, data: &[u8]) -> Result<Message> {
    let mut encoder = GzEncoder::new(vec![], Compression::fast());
    encoder.write_all(data).map_err(|_| Failure::Malformed)?;
    let bytes = encoder.finish().map_err(|_| Failure::Malformed)?;
    if bytes.len() > MAX_BODY {
        return Err(Failure::Oversize);
    }
    let mut frame = vec![0x11, kind, codec | 1, 0];
    frame.extend_from_slice(&(bytes.len() as u32).to_be_bytes());
    frame.extend_from_slice(&bytes);
    Ok(Message::Binary(frame.into()))
}
fn volc_decode(raw: &[u8]) -> Result<(Value, bool)> {
    if raw.len() < 8 || raw[0] >> 4 != 1 || raw[0] & 15 == 0 {
        return Err(Failure::Malformed);
    }
    let mut pos = (raw[0] & 15) as usize * 4;
    let flags = raw[1] & 15;
    if raw[1] >> 4 == 15 {
        return Err(Failure::Unavailable);
    }
    if raw[1] >> 4 != 9 || flags > 3 || raw[2] >> 4 != 1 || raw[2] & 15 > 1 {
        return Err(Failure::Malformed);
    }
    if flags & 1 != 0 {
        pos += 4;
    }
    let size = raw.get(pos..pos + 4).ok_or(Failure::Malformed)?;
    let data = &raw[pos + 4..];
    if size != (data.len() as u32).to_be_bytes() || data.len() > MAX_BODY {
        return Err(Failure::Malformed);
    }
    let mut unzipped = vec![];
    let bytes = if raw[2] & 1 != 0 {
        GzDecoder::new(data)
            .take(MAX_BODY as u64 + 1)
            .read_to_end(&mut unzipped)
            .map_err(|_| Failure::Malformed)?;
        if unzipped.len() > MAX_BODY {
            return Err(Failure::Oversize);
        }
        &unzipped
    } else {
        data
    };
    let body: Value = serde_json::from_slice(bytes).map_err(|_| Failure::Malformed)?;
    if !matches!(body["code"].as_u64(), None | Some(0 | 20000000)) {
        return Err(Failure::Unavailable);
    }
    Ok((body, flags & 2 != 0))
}
fn config(c: &Speech, rate: u32) -> Result<Message> {
    let o = &c.options;
    if c.protocol == "volcengine-asr" {
        let mut audio = json!({"format":"pcm","codec":"raw","rate":rate,"bits":16,"channel":1});
        if c.url.path().ends_with("/bigmodel_nostream")
            && let Some(language) = o.hint()
        {
            audio["language"] = json!(language);
        }
        let mut request = json!({"model_name":c.model,"result_type":"full"});
        if !o.vocabulary_id.is_empty() {
            request["corpus"]["boosting_table_id"] = json!(o.vocabulary_id);
        }
        let mut context = json!({});
        if !o.hotwords.is_empty() {
            context["hotwords"] = json!(
                o.hotwords
                    .iter()
                    .map(|word| json!({"word":word}))
                    .collect::<Vec<_>>()
            );
        }
        if !o.prompt.is_empty() {
            context["context_type"] = json!("dialog_ctx");
            context["context_data"] = json!([{"text":o.prompt}]);
        }
        if !o.hotwords.is_empty() || !o.prompt.is_empty() {
            request["corpus"]["context"] = json!(context.to_string());
        }
        return volc_encode(
            0x10,
            0x10,
            json!({"audio":audio,"request":request})
                .to_string()
                .as_bytes(),
        );
    }
    let mut config =
        json!({"model":c.model,"audio_format":"pcm_s16le","sample_rate":rate,"num_channels":1});
    if let Some(lang) = o.hint() {
        config["language_hints"] = json!([lang]);
    }
    if !o.prompt.is_empty() {
        config["context"]["text"] = json!(o.prompt);
    }
    if !o.hotwords.is_empty() {
        config["context"]["terms"] = json!(o.hotwords);
    }
    Ok(event(config))
}
pub(super) async fn transcribe<S: AsyncRead + AsyncWrite + Unpin>(
    wire: &mut Wire<S>,
    c: &Speech,
    pcm: &[u8],
    rate: u32,
    started: Instant,
) -> Result<(String, Option<u64>)> {
    let eleven = c.protocol == "elevenlabs-realtime";
    let volc = c.protocol == "volcengine-asr";
    if eleven {
        let start = timeout(Duration::from_secs(15), wire.json())
            .await
            .map_err(|_| Failure::Interrupted)??;
        if start["message_type"] != "session_started" {
            return Err(Failure::Unavailable);
        }
    } else {
        wire.send(config(c, rate)?).await?;
    }
    let mut sent = 0;
    let mut first = None;
    let mut text = String::new();
    let mut tail = false;
    let mut awaiting = None;
    let mut next = Instant::now();
    loop {
        let left = awaiting.map_or(Duration::from_secs(600), |at: Instant| {
            at.saturating_duration_since(Instant::now())
        });
        if left.is_zero() {
            return Err(Failure::Interrupted);
        }
        tokio::select! {
            _=tokio::time::sleep(left)=>return Err(Failure::Interrupted),
            _=tokio::time::sleep_until(next.into()), if awaiting.is_none()=>{
                let end=(sent+if volc{6400}else{3200}).min(pcm.len());
                let bytes=&pcm[sent..end];
                let commit=end==pcm.len() || (eleven && end.is_multiple_of(640000));
                let packet=if eleven{
                    let mut data=json!({"message_type":"input_audio_chunk","audio_base_64":STANDARD.encode(bytes),"sample_rate":16000,"commit":commit});
                    if sent==0&&!c.options.prompt.is_empty(){data["previous_text"]=json!(c.options.prompt);}
                    event(data)
                }else if volc{
                    next=Instant::now()+Duration::from_millis(200);
                    volc_encode(if commit{0x22}else{0x20},0,bytes)?
                }else{
                    Message::Binary(bytes.to_vec().into())
                };
                wire.send(packet).await?;
                sent=end;
                if commit{
                    awaiting=Some(Instant::now()+Duration::from_secs(30));
                    if !volc && !eleven{wire.send(Message::Text("".into())).await?;}
                }
            }
            packet=wire.read()=>{
                let packet=packet?;
                let done=if volc{
                    let Message::Binary(data)=packet else{return Err(Failure::Malformed)};
                    let (v,done)=volc_decode(&data)?;
                    if let Some(t)=v["result"]["text"].as_str(){text=t.to_owned();}
                    done
                }else{
                    let Message::Text(data)=packet else{return Err(Failure::Malformed)};
                    let v:Value=serde_json::from_str(&data).map_err(|_|Failure::Malformed)?;
                    if eleven{
                        match v["message_type"].as_str(){
                            Some("partial_transcript")=>{if v["text"].as_str().is_some_and(|s|!s.is_empty()){first.get_or_insert_with(||elapsed(started));}false},
                            Some("committed_transcript") if awaiting.is_some()=>{
                                text.push_str(v["text"].as_str().ok_or(Failure::Malformed)?);
                                if sent==pcm.len(){true}else{awaiting=None;false}
                            }
                            _=>return Err(Failure::Unavailable)
                        }
                    }else{
                        if v["error_code"].as_u64().unwrap_or(0)!=0 || !v["error_type"].as_str().unwrap_or("").is_empty(){return Err(Failure::Unavailable)}
                        if let Some(tokens)=v["tokens"].as_array(){
                            tail=false;
                            for token in tokens{
                                let t=token["text"].as_str().ok_or(Failure::Malformed)?;
                                if t.is_empty() || matches!(t,"<end>"|"<fin>"){continue}
                                if token["is_final"]==true{text.push_str(t);}else{tail=true;}
                            }
                        }
                        v["finished"]==true
                    }
                };
                if text.len()>MAX_BODY{return Err(Failure::Oversize)}
                if !text.is_empty()||tail{first.get_or_insert_with(||elapsed(started));}
                if done{
                    if sent!=pcm.len() || awaiting.is_none() || tail || text.trim().is_empty(){return Err(Failure::Malformed)}
                    return Ok((text,first))
                }
            }
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bounded_volc() {
        let Message::Binary(data) = volc_encode(0x92, 0x10, br#"{"code":20000000}"#).unwrap()
        else {
            panic!()
        };
        assert!(volc_decode(&data).unwrap().1);
        for n in 0..data.len() {
            assert!(volc_decode(&data[..n]).is_err());
        }
        let Message::Binary(large) = volc_encode(0x92, 0x10, &vec![0; MAX_BODY + 1]).unwrap()
        else {
            panic!()
        };
        assert_eq!(volc_decode(&large), Err(Failure::Oversize));
    }
}
