// live/webrtc.js
// WebRTC peer-connection wrapper for Live video/audio calls.

const ICE_SERVERS = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
];

const PC_CONFIG = { iceServers: ICE_SERVERS };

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
  } = opts;

  const pc = new RTCPeerConnection({ iceServers });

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

  return pc;
}

/**
 * Create an offer SDP.
 */
export async function createOffer(pc) {
  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);
  return offer.sdp;
}

/**
 * Create an answer SDP.
 */
export async function createAnswer(pc) {
  const answer = await pc.createAnswer();
  await pc.setLocalDescription(answer);
  return answer.sdp;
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
 */
export function addStream(pc, stream) {
  stream.getTracks().forEach((track) => pc.addTrack(track, stream));
}

/**
 * Create a data channel for text/chat alongside the call.
 */
export function createDataChannel(pc, label, onOpen, onMessage, onClose) {
  const dc = pc.createDataChannel(label, { negotiated: false });
  dc.onopen = () => onOpen && onOpen(dc);
  dc.onmessage = (event) => onMessage && onMessage(dc, event.data);
  dc.onclose = () => onClose && onClose(dc);
  return dc;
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
export function parseIceCandidate(candidateJson) {
  return new RTCIceCandidate(candidateJson);
}
*/
export function parseIceCandidate(candidateJson) {
  return new RTCIceCandidate(candidateJson);
}
