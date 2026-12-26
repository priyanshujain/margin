use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

const DATA: u8 = 0x0;
const HEADERS: u8 = 0x1;
const SETTINGS: u8 = 0x4;
const END_STREAM: u8 = 0x1;
const ACK: u8 = 0x1;
const END_HEADERS: u8 = 0x4;
const PADDED: u8 = 0x8;
const STATUS_200: u8 = 0x88;

const CHUNK: usize = 1024;
const CHUNKS: usize = 300;

fn frame(kind: u8, flags: u8, stream: u32, payload: &[u8]) -> Vec<u8> {
    let mut out = (payload.len() as u32).to_be_bytes()[1..].to_vec();
    out.extend([kind, flags]);
    out.extend(stream.to_be_bytes());
    out.extend(payload);
    out
}

async fn request_stream(socket: &mut TcpStream) -> std::io::Result<u32> {
    let mut preface = [0; 24];
    socket.read_exact(&mut preface).await?;
    loop {
        let mut head = [0; 9];
        socket.read_exact(&mut head).await?;
        let mut payload = vec![0; u32::from_be_bytes([0, head[0], head[1], head[2]]) as usize];
        socket.read_exact(&mut payload).await?;
        if head[3] == HEADERS {
            return Ok(u32::from_be_bytes([head[5], head[6], head[7], head[8]]));
        }
    }
}

async fn pad_after_every_chunk(listener: TcpListener) -> std::io::Result<()> {
    let (mut socket, _) = listener.accept().await?;
    let stream = request_stream(&mut socket).await?;
    let mut reply = frame(SETTINGS, 0, 0, &[]);
    reply.extend(frame(SETTINGS, ACK, 0, &[]));
    reply.extend(frame(HEADERS, END_HEADERS, stream, &[STATUS_200]));
    for _ in 0..CHUNKS {
        reply.extend(frame(DATA, 0, stream, &[b'x'; CHUNK]));
        reply.extend(frame(DATA, PADDED, stream, &[3, 0, 0, 0]));
    }
    reply.extend(frame(DATA, END_STREAM, stream, &[]));
    socket.write_all(&reply).await?;
    socket.read_to_end(&mut Vec::new()).await?;
    Ok(())
}

#[tokio::test]
async fn a_response_padded_the_way_google_pads_it_is_read_whole() {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("a port");
    let url = format!("http://{}", listener.local_addr().expect("an address"));
    tokio::spawn(pad_after_every_chunk(listener));
    let client = reqwest::Client::builder()
        .http2_prior_knowledge()
        .build()
        .expect("a client");

    let body = client.get(url).send().await.expect("headers").text().await;

    assert_eq!(body.expect("the whole body").len(), CHUNK * CHUNKS);
}
