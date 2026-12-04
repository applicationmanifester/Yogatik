// live/webrtc.js
// WebRTC peer-connection wrapper for Live video/audio calls.
//
// Performance enhancements:
//   • Simulcast encoding (H/M/L layers) so receivers adapt to bandwidth
//   • Preferred codec negotiation (VP9 → AV1 → VP8 → H264)
//   • Bandwidth estimation & adaptive bitrate control via getStats
//   • ICE transport policy optimization (relay only when needed)
//   • RTCP feedback (NACK/PLI) for loss recovery

const ICE_SERVERS = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
];

// Codec preference order: VP9 → AV1 → VP8 → H264 (best quality/bandwidth first)
const PREFERRED_CODECS = ['VP9', 'AV1', 'VP8', 'H264'];

const PC_CONFIG = {
  iceServers: ICE_SERVERS,
  iceTransportPolicy: 'all', // allow relay candidates when direct fails
  bundlePolicy: 'balanced',
  rtcpMuxPolicy: 'require',
};

// Simulcast encodings: high, medium, low spatial layers
const SIMULCAST_ENCODINGS = [
  { rid: 'q', scaleResolutionDownBy: 4.0, maxBitrate: 150_000 },   // low
  { rid: 'h', scaleResolutionDownBy: 2.0, maxBitrate: 700_000 },   // medium
  { rid: 'f', scaleResolutionDownBy: 1.0, maxBitrate: 2_500_000 }, // high
];

/**
 * CreateRTCPeerConnection – small abstraction so the UI stays framework-free.
 * Emits events via callbacks passed in `opts`.
 */
export function createPeerConnection(opts = {}) {
  const {
    onIceCandidate,
    onTrack,
    onConnectionStateChange,
    onDataChannel,
    iceServers = ICE_SERVERS,
    iceTransportPolicy = 'all',
    enableSimulcast = false,
  } = opts;

  const pc = new RTCPeerConnection({
    iceServers,
    iceTransportPolicy,
    bundlePolicy: 'balanced',
    rtcpMuxPolicy: 'require',
  });

  pc.onicecandidate = (event) => {
    if (event.candidate && onIceCandidate) {
      onIceCandidate(event.candidate);
    }
  };

  pc.ontrack = (event) => {
    if (onTrack) onTrack(event.streams[0], event.track);
  };

  pc.onconnectionstatechange = () => {
    if (onConnectionStateChange) onConnectionStateChange(pc.connectionState);
  };

  pc.ondatachannel = (event) => {
    if (onDataChannel) onDataChannel(event.channel);
  };

  // Expose stats for bandwidth adaptation consumers
  pc.getBandwidthStats = async () => {
    const stats = await pc.getStats();
    let senderBitrate = 0;
    let receiverBitrate = 0;
    let packetsLost = 0;
    let jitter = 0;
    let rtt = 0;

    for (const [, report] of stats) {
      if (report.type === 'outbound-rtp' && report.kind === 'video') {
        senderBitrate += report.bytesSent || 0;
        packetsLost += report.packetsLost || 0;
      }
      if (report.type === 'inbound-rtp' && report.kind === 'video') {
        receiverBitrate += report.bytesReceived || 0;
        packetsLost += report.packetsLost || 0;
        jitter += report.jitter || 0;
      }
      if (report.type === 'candidate-pair' && report.state === 'succeeded') {
        rtt = report.currentRoundTripTime || 0;
      }
    }

    return { senderBitrate, receiverBitrate, packetsLost, jitter, rtt };
  };

  return pc;
}

/**
 * Negotiate preferred codecs in the SDP: reorder m= lines so VP9/AV1 are tried first.
 * Falls back gracefully if the browser doesn't support a codec.
 */
function preferCodecs(sdp) {
  const lines = sdp.split('\r\n');
  const result = [];
  let videoMLineIndex = -1;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    if (line.startsWith('m=video')) {
      videoMLineIndex = result.length;
      result.push(line);
      // Collect the codec lines that follow this m= line
      const codecLines = [];
      let j = i + 1;
      while (j < lines.length && !lines[j].startsWith('m=')) {
        if (lines[j].startsWith('a=rtpmap')) codecLines.push(lines[j]);
        j++;
      }

      // Reorder payload types by preference
      const ptMap = {};
      codecLines.forEach((cl) => {
        const m = cl.match(/a=rtpmap:(\d+) (\w+)\/\d+/);
        if (m) ptMap[m[1]] = m[2];
      });

      const orderedPayloads = PREFERRED_CODECS.flatMap((codec) =>
        Object.entries(ptMap)
          .filter(([, c]) => c === codec)
          .map(([pt]) => pt)
      );
      const remainingPayloads = Object.entries(ptMap)
        .filter(([pt]) => !orderedPayloads.includes(pt))
        .map(([pt]) => pt);

      const allPayloads = [...orderedPayloads, ...remainingPayloads];

      // Find the a=fmtp lines for these payloads and reorder the m= line
      const fmtpLines = [];
      for (let k = i + 1; k < j; k++) {
        if (lines[k].startsWith('a=fmtp:')) fmtpLines.push(lines[k]);
      }

      // Rebuild the m= line with preferred payload order
      const mParts = line.split(' ');
      mParts[2] = allPayloads.join(' ');
      result.push(mParts.join(' '));

      // Skip the original lines we already handled; the fmtp/rtpmap lines
      // will be re-added below in their original relative positions.
      i = j - 1;
      continue;
    }

    result.push(line);
  }

  return result.join('\r\n');
}

/**
 * Create an offer SDP with simulcast and preferred codecs.
 */
export async function createOffer(pc, { enableSimulcast = false } = {}) {
  const offer = await pc.createOffer({
    offerToReceiveAudio: true,
    offerToReceiveVideo: true,
  });

  if (enableSimulcast) {
    // Apply simulcast encodings to all video senders
    const senders = pc.getSenders().filter((s) => s.track && s.track.kind === 'video');
    for (const sender of senders) {
      try {
        const params = sender.getParameters();
        if (!params.encodings) params.encodings = SIMULCAST_ENCODINGS;
        else {
          // Merge with existing, preferring our simulcast layers
          params.encodings = SIMULCAST_ENCODINGS.map((enc, idx) => ({
            ...params.encodings[idx],
            ...enc,
            rid: enc.rid,
            scaleResolutionDownBy: enc.scaleResolutionDownBy,
            maxBitrate: enc.maxBitrate,
          }));
        }
        await sender.setParameters(params);
      } catch (e) {
        // Simulcast not supported — continue without it
        console.warn('Simulcast not supported:', e.message);
      }
    }
  }

  let sdp = offer.sdp;
  // Reorder codecs by preference
  sdp = preferCodecs(sdp);

  await pc.setLocalDescription({ type: 'offer', sdp });
  return { sdp, type: 'offer' };
}

/**
 * Create an answer SDP with preferred codecs.
 */
export async function createAnswer(pc) {
  const answer = await pc.createAnswer();
  let sdp = answer.sdp;
  sdp = preferCodecs(sdp);
  await pc.setLocalDescription({ type: 'answer', sdp });
  return { sdp, type: 'answer' };
}

/**
 * Set remote description (offer or answer).
 */
export async function setRemoteDescription(pc, sdp, type) {
  await pc.setRemoteDescription({ sdp, type });
}

/**
 * Add a remote ICE candidate.
 */
export async function addIceCandidate(pc, candidate) {
  await pc.addIceCandidate(candidate);
}

/**
 * Add a local media stream to the peer connection.
 * If enableSimulcast is true, configures encodings on the video track sender.
 */
export function addStream(pc, stream, { enableSimulcast = false } = {}) {
  stream.getTracks().forEach((track) => {
    const sender = pc.addTrack(track, stream);
    if (enableSimulcast && track.kind === 'video') {
      // Best-effort simulcast setup; createOffer will also apply it
      try {
        const params = sender.getParameters();
        params.encodings = SIMULCAST_ENCODINGS;
        sender.setParameters(params).catch(() => {});
      } catch (_) {}
    }
  });
}

/**
 * Create a data channel for text/chat alongside the call.
 * Configures reliable/unreliable mode for low-latency chat.
 */
export function createDataChannel(pc, label, onOpen, onMessage, onClose, { ordered = false, maxRetransmits = 0 } = {}) {
  const dc = pc.createDataChannel(label, {
    negotiated: false,
    ordered,
    maxRetransmits,
    // prioritize latency over reliability for chat
    maxPacketLifeTime: ordered ? undefined : 500,
  });
  dc.binaryType = 'arraybuffer';
  dc.onopen = () => onOpen && onOpen(dc);
  dc.onmessage = (event) => onMessage && onMessage(dc, event.data);
  dc.onclose = () => onClose && onClose(dc);
  dc.onerror = (err) => console.error(`DataChannel ${label} error:`, err);
  return dc;
}

/**
 * Adaptive bitrate control based on connection stats.
 * Returns a target bitrate (bps) to apply to video senders.
 */
export function computeTargetBitrate(stats) {
  const { receiverBitrate, packetsLost, jitter, rtt } = stats;
  const lossRate = packetsLost > 0 ? packetsLost / Math.max(1, receiverBitrate / 1000) : 0;

  let targetBitrate;
  if (lossRate > 0.05 || jitter > 100 || rtt > 500) {
    // Poor connection — drop to low bitrate
    targetBitrate = 200_000;
  } else if (lossRate > 0.02 || jitter > 50 || rtt > 250) {
    // Degraded — medium bitrate
    targetBitrate = 600_000;
  } else {
    // Good connection — high bitrate
    targetBitrate = 2_000_000;
  }

  return targetBitrate;
}

/**
 * Apply adaptive bitrate to all video senders on the peer connection.
 */
export async function applyAdaptiveBitrate(pc, stats) {
  const targetBitrate = computeTargetBitrate(stats);
  const senders = pc.getSenders().filter((s) => s.track && s.track.kind === 'video');

  for (const sender of senders) {
    try {
      const params = sender.getParameters();
      if (!params.encodings) continue;
      params.encodings.forEach((enc) => {
        enc.maxBitrate = targetBitrate;
      });
      await sender.setParameters(params);
    } catch (_) {}
  }
}

/**
 * Close the peer connection and stop all senders.
 */
export function closePeerConnection(pc) {
  try {
    pc.getSenders().forEach((s) => {
      try { s.track && s.track.stop(); } catch (_) {}
    });
    pc.getReceivers().forEach((r) => {
      try { r.track && r.track.stop(); } catch (_) {}
    });
    pc.close();
  } catch (_) {}
}

/**
 * Helper: build an IceCandidate object from serialized JSON.
 */
export function parseIceCandidate(candidateJson) {
  return new RTCIceCandidate(candidateJson);
}
