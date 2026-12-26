use super::*;
use tokio::io::DuplexStream;
use tokio_tungstenite::tungstenite::protocol::Role;

fn config(protocol: &str) -> Speech {
    Speech::new(
        "wss://speech.example/v1",
        protocol,
        "gpt-live-transcribe",
        "test-key".into(),
        SpeechOptions {
            language: "zh".into(),
            hotwords: vec!["Astering".into()],
            ..Default::default()
        },
    )
    .unwrap()
}
async fn fixture() -> (Wire<DuplexStream>, Wire<DuplexStream>) {
    let (a, b) = tokio::io::duplex(64 * 1024);
    let server = Wire {
        ws: WebSocketStream::from_raw_socket(b, Role::Server, None).await,
        total: 0,
    };
    let client = Wire {
        ws: WebSocketStream::from_raw_socket(a, Role::Client, None).await,
        total: 0,
    };
    (client, server)
}
#[tokio::test]
async fn openai_command_persistent_socket() {
    let (mut client, mut server) = fixture().await;
    let c = config("openai-realtime");
    let (audio, receiver) = mpsc::channel(2);
    let (sender, mut events) = mpsc::channel(2);
    let mock = async {
        let setup = server.json().await.unwrap();
        let opts = &setup["session"]["audio"]["input"];
        assert_eq!(opts["format"]["rate"], 24000);
        assert_eq!(opts["transcription"]["languages"][0], "zh");
        assert_eq!(opts["transcription"]["keywords"][0], "Astering");
        assert!(!setup.to_string().contains("test-key"));
        server
            .send(event(json!({"type":"session.updated"})))
            .await
            .unwrap();
        assert!(matches!(events.recv().await, Some(SpeechEvent::Ready)));
        for i in 1..=2 {
            let item = format!("private-provider-id-{i}");
            audio.send(SpeechFrame::Pcm(vec![0; 4800])).await.unwrap();
            audio.send(SpeechFrame::Commit).await.unwrap();
            assert_eq!(
                server.json().await.unwrap()["type"],
                "input_audio_buffer.append"
            );
            assert_eq!(
                server.json().await.unwrap()["type"],
                "input_audio_buffer.commit"
            );
            server
                .send(event(
                    json!({"type":"input_audio_buffer.committed","item_id":item}),
                ))
                .await
                .unwrap();
            server.send(event(json!({"type":"conversation.item.input_audio_transcription.delta","item_id":item,"delta":"开"}))).await.unwrap();
            server.send(event(json!({"type":"conversation.item.input_audio_transcription.completed","item_id":item,"transcript":"开会"}))).await.unwrap();
            let Some(SpeechEvent::Caption(a)) = events.recv().await else {
                panic!()
            };
            let Some(SpeechEvent::Caption(b)) = events.recv().await else {
                panic!()
            };
            assert!(!a.complete && b.complete);
            assert_eq!(a.id, b.id);
            assert_ne!(a.id, item);
            assert_eq!(b.end_ms, 100 * i);
            assert_eq!(b.text, "开会");
        }
        audio.send(SpeechFrame::Finish).await.unwrap();
    };
    let (res, ()) = tokio::join!(
        exchange(
            &mut client,
            &c,
            SpeechMode::Command,
            24000,
            receiver,
            sender
        ),
        mock
    );
    res.unwrap();
}
#[tokio::test]
async fn alicloud_duplex_notes() {
    for protocol in ["dashscope-asr", "qwen-asr-realtime"] {
        let (mut client, mut server) = fixture().await;
        let c = config(protocol);
        let (audio, receiver) = mpsc::channel(4);
        let (sender, mut events) = mpsc::channel(4);
        let mock = async {
            let start = server.json().await.unwrap();
            let task = &start["header"]["task_id"];
            let dash = protocol == "dashscope-asr";
            if dash {
                assert_eq!(start["payload"]["parameters"]["heartbeat"], true);
                assert_eq!(start["payload"]["parameters"]["vocabulary"]["Astering"], 3);
                server
                    .send(event(
                        json!({"header":{"task_id":task,"event":"task-started"}}),
                    ))
                    .await
                    .unwrap();
            } else {
                assert_eq!(start["session"]["turn_detection"]["type"], "server_vad");
                server
                    .send(event(json!({"type":"session.updated"})))
                    .await
                    .unwrap();
            }
            assert!(matches!(events.recv().await, Some(SpeechEvent::Ready)));
            audio.send(SpeechFrame::Pcm(vec![1; 3200])).await.unwrap();
            audio.send(SpeechFrame::Finish).await.unwrap();
            if dash {
                assert!(matches!(server.read().await.unwrap(), Message::Binary(_)));
                assert_eq!(
                    server.json().await.unwrap()["header"]["action"],
                    "finish-task"
                );
                for done in [false, true] {
                    server.send(event(json!({"header":{"task_id":task,"event":"result-generated"},"payload":{"output":{"sentence":{"sentence_id":1,"text":"开会","begin_time":20,"end_time":80,"sentence_end":done}}}}))).await.unwrap();
                }
                server
                    .send(event(
                        json!({"header":{"task_id":task,"event":"task-finished"}}),
                    ))
                    .await
                    .unwrap();
            } else {
                assert_eq!(
                    server.json().await.unwrap()["type"],
                    "input_audio_buffer.append"
                );
                assert_eq!(server.json().await.unwrap()["type"], "session.finish");
                for v in [
                    json!({"type":"input_audio_buffer.speech_started","item_id":"q","audio_start_ms":20}),
                    json!({"type":"conversation.item.input_audio_transcription.text","item_id":"q","text":"开","stash":"会"}),
                    json!({"type":"input_audio_buffer.speech_stopped","item_id":"q","audio_end_ms":80}),
                    json!({"type":"conversation.item.input_audio_transcription.completed","item_id":"q","transcript":"开会"}),
                    json!({"type":"session.finished"}),
                ] {
                    server.send(event(v)).await.unwrap();
                }
            }
            let Some(SpeechEvent::Caption(a)) = events.recv().await else {
                panic!()
            };
            let Some(SpeechEvent::Caption(b)) = events.recv().await else {
                panic!()
            };
            assert_eq!(a.id, b.id);
            assert!(!a.complete && b.complete && !b.timing_estimated);
            assert_eq!((b.start_ms, b.end_ms), (20, 80));
            assert_eq!(b.text, "开会");
        };
        let (res, ()) = tokio::join!(
            exchange(&mut client, &c, SpeechMode::Note, 16000, receiver, sender),
            mock
        );
        res.unwrap();
    }
}
#[tokio::test]
async fn ws_loopback_denied() {
    for base in [
        "wss://127.0.0.1:1234",
        "wss://10.0.0.1",
        "wss://169.254.169.254",
    ] {
        let c = Speech::new(
            base,
            "openai-realtime",
            "gpt-live-transcribe",
            "test".into(),
            SpeechOptions::default(),
        )
        .unwrap();
        assert!(matches!(connect(&c).await, Err(Failure::Destination)));
    }
}
#[test]
fn commands_do_not_commit_on_disconnect() {
    let mut turns = Turns::new(SpeechMode::Command);
    turns.push(SpeechFrame::Pcm(vec![5; 4800])).unwrap();
    assert_eq!(turns.push(SpeechFrame::Finish), Err(Failure::Interrupted));
}
#[test]
fn adaptive_notes_keep_order() {
    let mut turns = Turns::new(SpeechMode::Note);
    for id in ["a", "b"] {
        let frame = (0..2400)
            .flat_map(|i| {
                if i % 2 == 0 {
                    4000i16.to_le_bytes()
                } else {
                    0i16.to_le_bytes()
                }
            })
            .collect();
        turns.push(SpeechFrame::Pcm(frame)).unwrap();
        turns.receive(&json!({"type":"conversation.item.input_audio_transcription.delta","item_id":id,"delta":"因为"})).unwrap();
        for _ in 0..13 {
            let frames = turns.push(SpeechFrame::Pcm(vec![0; 4800])).unwrap();
            assert_eq!(frames.len(), 1);
        }
        let frames = turns.push(SpeechFrame::Pcm(vec![0; 4800])).unwrap();
        assert_eq!(frames[1]["type"], "input_audio_buffer.commit");
        turns
            .receive(&json!({"type":"input_audio_buffer.committed","item_id":id}))
            .unwrap();
    }
    let complete = |id: &str| json!({"type":"conversation.item.input_audio_transcription.completed","item_id":id,"transcript":id});
    assert!(turns.receive(&complete("b")).unwrap().is_empty());
    let finals = turns.receive(&complete("a")).unwrap();
    assert_eq!(
        finals.iter().map(|d| d.text.as_str()).collect::<String>(),
        "ab"
    );
    assert!(turns.receive(&complete("b")).unwrap().is_empty());
    assert!(turns.receive(&complete("unknown")).is_err());
}
#[tokio::test]
async fn file_sockets_require_end_of_stream() {
    for protocol in ["soniox-realtime", "volcengine-asr", "elevenlabs-realtime"] {
        let (mut client, mut server) = fixture().await;
        let c = config(protocol);
        let mock = async {
            match protocol {
                "soniox-realtime" => {
                    assert_eq!(server.json().await.unwrap()["sample_rate"], 16000);
                    assert!(matches!(server.read().await.unwrap(), Message::Binary(_)));
                    assert!(
                        matches!(server.read().await.unwrap(),Message::Text(t) if t.is_empty())
                    );
                    server.send(event(json!({"finished":true,"tokens":[{"text":"转写","is_final":true},{"text":"<fin>","is_final":true}]}))).await.unwrap();
                }
                "elevenlabs-realtime" => {
                    server
                        .send(event(json!({"message_type":"session_started"})))
                        .await
                        .unwrap();
                    assert_eq!(server.json().await.unwrap()["commit"], true);
                    server
                        .send(event(
                            json!({"message_type":"committed_transcript","text":"转写"}),
                        ))
                        .await
                        .unwrap();
                }
                _ => {
                    assert!(
                        matches!(server.read().await.unwrap(),Message::Binary(b) if b[1]==0x10)
                    );
                    assert!(
                        matches!(server.read().await.unwrap(),Message::Binary(b) if b[1]==0x22)
                    );
                    let body = json!({"code":20000000,"result":{"text":"转写"}}).to_string();
                    let mut frame = vec![0x11, 0x92, 0x10, 0];
                    frame.extend_from_slice(&(body.len() as u32).to_be_bytes());
                    frame.extend_from_slice(body.as_bytes());
                    server.send(Message::Binary(frame.into())).await.unwrap();
                }
            }
        };
        let (out, ()) = tokio::join!(
            file_only::transcribe(&mut client, &c, &[1; 3200], 16000, Instant::now()),
            mock
        );
        assert_eq!(out.unwrap().0, "转写");
    }
}

#[tokio::test]
async fn probes_wait_for_success_without_audio() {
    for protocol in ["dashscope-asr", "qwen-asr-realtime"] {
        let c = config(protocol);
        let (mut client, mut server) = fixture().await;
        let mock = async {
            let setup = server.json().await.unwrap();
            if protocol == "dashscope-asr" {
                let task = &setup["header"]["task_id"];
                server
                    .send(event(
                        json!({"header":{"task_id":task,"event":"task-started"}}),
                    ))
                    .await
                    .unwrap();
                assert_eq!(
                    server.json().await.unwrap()["header"]["action"],
                    "finish-task"
                );
                server
                    .send(event(
                        json!({"header":{"task_id":task,"event":"task-finished"}}),
                    ))
                    .await
                    .unwrap();
            } else {
                assert_eq!(setup["type"], "session.update");
                server
                    .send(event(json!({"type":"session.updated"})))
                    .await
                    .unwrap();
                assert_eq!(server.json().await.unwrap()["type"], "session.finish");
                server
                    .send(event(json!({"type":"session.finished"})))
                    .await
                    .unwrap();
            }
        };
        let (ok, ()) = tokio::join!(handshake(&mut client, &c), mock);
        ok.unwrap();
        let (mut client, mut server) = fixture().await;
        server
            .send(event(json!({"type":"session.finished"})))
            .await
            .unwrap();
        assert_eq!(handshake(&mut client, &c).await, Err(Failure::Malformed));
    }
}
