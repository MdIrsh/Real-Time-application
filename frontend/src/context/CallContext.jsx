import React, {
  createContext,
  useContext,
  useState,
  useEffect,
  useRef,
  useCallback,
} from "react";
import { useSelector } from "react-redux";
import {
  startOutgoingRingtone,
  startIncomingRingtone,
  stopCallSounds,
  playCallConnectedTone,
  resumeAudioContext,
} from "../utils/callSounds";
import { getIceServers, DEFAULT_STUN_CONFIG } from "../utils/iceServers";
import toast from "react-hot-toast";

const CallContext = createContext(null);

const OUTGOING_RING_TIMEOUT_MS = 45000;
const NETWORK_RECOVERY_TIMEOUT_MS = 12000;

export const CallProvider = ({ children }) => {
  const { socket } = useSelector((store) => store.socket);
  const { authUser, otherUsers } = useSelector((store) => store.user);

  const [callActive, setCallActive] = useState(false);
  const [isIncoming, setIsIncoming] = useState(false);
  const [callUser, setCallUser] = useState(null);
  const [callType, setCallType] = useState("audio"); // "audio" | "video"
  const [callStatus, setCallStatus] = useState("Ringing..."); // "Calling...", "Connecting...", "Connected", "Ended"
  const [callSeconds, setCallSeconds] = useState(0);

  const [isMuted, setIsMuted] = useState(false);
  const [isVideoOff, setIsVideoOff] = useState(false);
  const [isRemoteVideoOff, setIsRemoteVideoOff] = useState(false);
  const [isRemoteMuted, setIsRemoteMuted] = useState(false);
  const [facingMode, setFacingMode] = useState("user"); // "user" (front) or "environment" (back)
  const facingModeRef = useRef("user");
  const [audioBlocked, setAudioBlocked] = useState(false);
  const [micPermissionDenied, setMicPermissionDenied] = useState(false);
  const [callVolume, setCallVolume] = useState(1.0); // 0.0 (mute) to 2.0 (boosted)
  const callVolumeRef = useRef(1.0);

  const audioSourceNodeRef = useRef(null);
  const audioGainNodeRef = useRef(null);

  const changeCallVolume = useCallback((newVol) => {
    const val = Math.max(0, Math.min(2.0, parseFloat(newVol)));
    setCallVolume(val);
    callVolumeRef.current = val;
    if (remoteAudioRef.current) {
      remoteAudioRef.current.volume = Math.min(1.0, val);
    }
    if (remoteVideoRef.current) {
      remoteVideoRef.current.volume = Math.min(1.0, val);
    }
    if (audioGainNodeRef.current && typeof window !== "undefined") {
      try {
        audioGainNodeRef.current.gain.value = val;
      } catch (e) {}
    }
  }, []);

  const [localStream, setLocalStream] = useState(null);
  const [remoteStream, setRemoteStream] = useState(null);

  const localStreamRef = useRef(null);
  const remoteStreamRef = useRef(null);
  const peerConnectionRef = useRef(null);
  const incomingSignalRef = useRef(null);
  const callUserRef = useRef(null);
  const callActiveRef = useRef(false);
  const callTypeRef = useRef("audio");
  const isCallerRef = useRef(false);
  const callAttemptIdRef = useRef(0);
  const ringTimeoutRef = useRef(null);
  const reconnectFailTimerRef = useRef(null);
  const iceRestartInFlightRef = useRef(false);
  const candidateQueueRef = useRef([]);

  const localVideoRef = useRef(null);
  const remoteVideoRef = useRef(null);
  const remoteAudioRef = useRef(null);

  useEffect(() => {
    callUserRef.current = callUser;
  }, [callUser]);

  useEffect(() => {
    callActiveRef.current = callActive;
  }, [callActive]);

  useEffect(() => {
    callTypeRef.current = callType;
  }, [callType]);

  // Clean up peer connection and media tracks
  const cleanupCall = useCallback(() => {
    callAttemptIdRef.current += 1;
    stopCallSounds();

    if (ringTimeoutRef.current) {
      clearTimeout(ringTimeoutRef.current);
      ringTimeoutRef.current = null;
    }
    if (reconnectFailTimerRef.current) {
      clearTimeout(reconnectFailTimerRef.current);
      reconnectFailTimerRef.current = null;
    }
    iceRestartInFlightRef.current = false;
    isCallerRef.current = false;
    callActiveRef.current = false;

    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }

    if (audioSourceNodeRef.current) {
      try {
        audioSourceNodeRef.current.disconnect();
      } catch (e) {}
      audioSourceNodeRef.current = null;
    }
    if (audioGainNodeRef.current) {
      try {
        audioGainNodeRef.current.disconnect();
      } catch (e) {}
      audioGainNodeRef.current = null;
    }

    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((track) => {
        track.onended = null;
        try {
          track.stop();
        } catch (e) {}
      });
      localStreamRef.current = null;
    }

    if (remoteStreamRef.current) {
      remoteStreamRef.current.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch (e) {}
      });
      remoteStreamRef.current = null;
    }

    if (peerConnectionRef.current) {
      const pc = peerConnectionRef.current;
      pc.ontrack = null;
      pc.onicecandidate = null;
      pc.oniceconnectionstatechange = null;
      pc.onconnectionstatechange = null;
      try {
        pc.close();
      } catch (e) {}
      peerConnectionRef.current = null;
    }

    if (localVideoRef.current) {
      localVideoRef.current.srcObject = null;
    }
    if (remoteVideoRef.current) {
      remoteVideoRef.current.srcObject = null;
    }
    if (remoteAudioRef.current) {
      remoteAudioRef.current.srcObject = null;
    }

    incomingSignalRef.current = null;
    candidateQueueRef.current = [];
    setLocalStream(null);
    setRemoteStream(null);
    setAudioBlocked(false);
    setCallActive(false);
    setIsIncoming(false);
    setCallUser(null);
    setCallStatus("Ended");
    setCallSeconds(0);
    setIsMuted(false);
    setIsVideoOff(false);
    setIsRemoteVideoOff(false);
    setIsRemoteMuted(false);
    setMicPermissionDenied(false);
    setCallVolume(1.0);
    callVolumeRef.current = 1.0;
    facingModeRef.current = "user";
    setFacingMode("user");
  }, []);

  // End Call function
  const endCall = useCallback(() => {
    const targetUser = callUserRef.current;
    if (socket && targetUser?._id) {
      socket.emit("endCall", { to: targetUser._id });
    }
    cleanupCall();
  }, [socket, cleanupCall]);

  // Decline Incoming Call
  const declineIncomingCall = useCallback(() => {
    const targetUser = callUserRef.current;
    if (socket && targetUser?._id) {
      socket.emit("rejectCall", { to: targetUser._id });
    }
    cleanupCall();
  }, [socket, cleanupCall]);

  // Flush queued ICE candidates after setRemoteDescription completes
  const flushCandidateQueue = async (pc) => {
    while (candidateQueueRef.current.length > 0) {
      const cand = candidateQueueRef.current.shift();
      try {
        await pc.addIceCandidate(new RTCIceCandidate(cand));
      } catch (err) {
        console.error("Error adding queued candidate:", err);
      }
    }
  };

  // Acquire camera and mic stream with accurate permission & device error handling
  const getUserMediaStream = async (type, attemptId) => {
    if (!navigator?.mediaDevices?.getUserMedia) {
      toast.error(
        "Microphone/camera requires HTTPS or localhost! Browser blocks media on insecure HTTP."
      );
      return null;
    }

    let stream = null;
    let cameraUnavailable = false;
    try {
      const constraints = {
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video:
          type === "video"
            ? { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: "user" }
            : false,
      };
      stream = await navigator.mediaDevices.getUserMedia(constraints);
    } catch (err) {
      console.warn("Optimal constraints failed, attempting basic constraints:", err?.name);
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: true,
          video: type === "video",
        });
      } catch (basicErr) {
        if (type === "video") {
          try {
            stream = await navigator.mediaDevices.getUserMedia({
              audio: true,
              video: false,
            });
            cameraUnavailable = true;
            setIsVideoOff(true);
            toast("Camera unavailable — continuing with audio only", { icon: "🎙️" });
          } catch (audioErr) {
            stream = null;
            const errName = audioErr?.name || basicErr?.name || "";
            if (errName === "NotAllowedError" || errName === "PermissionDeniedError") {
              setMicPermissionDenied(true);
              toast.error("Microphone permission denied! Please allow mic access in browser settings.");
            } else if (errName === "NotFoundError" || errName === "DevicesNotFoundError") {
              toast.error("No microphone device found. Connect a microphone to place a call.");
            } else if (errName === "NotReadableError" || errName === "TrackStartError") {
              toast.error("Microphone or camera is currently in use by another application.");
            } else {
              setMicPermissionDenied(true);
              toast.error("Unable to access microphone for calling.");
            }
            return null;
          }
        } else {
          const errName = basicErr?.name || err?.name || "";
          if (errName === "NotAllowedError" || errName === "PermissionDeniedError") {
            setMicPermissionDenied(true);
            toast.error("Microphone permission denied! Please allow mic access in browser settings.");
          } else if (errName === "NotFoundError" || errName === "DevicesNotFoundError") {
            toast.error("No microphone device found. Connect a microphone to place a call.");
          } else if (errName === "NotReadableError" || errName === "TrackStartError") {
            toast.error("Microphone is currently in use by another application.");
          } else {
            setMicPermissionDenied(true);
            toast.error("Unable to access microphone.");
          }
          return null;
        }
      }
    }

    if (attemptId !== callAttemptIdRef.current) {
      stream?.getTracks().forEach((t) => t.stop());
      return null;
    }

    if (stream) {
      setMicPermissionDenied(false);
      stream.getAudioTracks().forEach((t) => {
        t.enabled = true;
        t.onended = () => {
          if (callActiveRef.current) {
            toast.error("Microphone disconnected during call.");
          }
        };
      });
      stream.getVideoTracks().forEach((t) => {
        t.onended = () => {
          if (callActiveRef.current) {
            setIsVideoOff(true);
            toast("Camera disconnected — switched to audio only", { icon: "📷" });
            if (socket && callUserRef.current?._id) {
              socket.emit("callMediaState", {
                to: callUserRef.current._id,
                isVideoOff: true,
                isMuted,
              });
            }
          }
        };
      });
      if (type === "video" && stream.getVideoTracks().length === 0) {
        cameraUnavailable = true;
        setIsVideoOff(true);
      }

      localStreamRef.current = stream;
      setLocalStream(stream);

      if (localVideoRef.current) {
        localVideoRef.current.srcObject = stream;
      }
      return { stream, cameraUnavailable };
    }
    return null;
  };

  // Unlock audio policy on user click
  const unlockAudioContext = () => {
    try {
      resumeAudioContext();
      if (typeof window !== "undefined" && "speechSynthesis" in window) {
        window.speechSynthesis.cancel();
      }
    } catch (e) {
      console.warn("Audio unlock warning:", e);
    }
  };

  // Attach remote stream to audio & video elements
  const attachRemoteStream = useCallback((stream) => {
    stopCallSounds();
    playCallConnectedTone();
    setCallStatus("Connected");
    setRemoteStream(stream);

    // Audio element: ALWAYS plays incoming audio cleanly (both voice call and video call)
    if (remoteAudioRef.current) {
      if (remoteAudioRef.current.srcObject !== stream) {
        remoteAudioRef.current.srcObject = stream;
      }
      remoteAudioRef.current.volume = callVolumeRef.current;
      remoteAudioRef.current.muted = false; // Always unmuted so voice is always heard!
      const playPromise = remoteAudioRef.current.play();
      if (playPromise !== undefined) {
        playPromise
          .then(() => {
            setAudioBlocked(false);
          })
          .catch((e) => {
            console.warn("Audio element autoplay restricted:", e);
            setAudioBlocked(true);

            // Resilient fallback: Route through Web Audio API to play directly through speakers
            try {
              const ctx = resumeAudioContext();
              if (ctx && stream && stream.getAudioTracks().length > 0) {
                if (audioSourceNodeRef.current) {
                  try { audioSourceNodeRef.current.disconnect(); } catch (err) {}
                }
                if (audioGainNodeRef.current) {
                  try { audioGainNodeRef.current.disconnect(); } catch (err) {}
                }
                const source = ctx.createMediaStreamSource(stream);
                const gain = ctx.createGain();
                gain.gain.setValueAtTime(callVolumeRef.current, ctx.currentTime);
                source.connect(gain);
                gain.connect(ctx.destination);
                audioSourceNodeRef.current = source;
                audioGainNodeRef.current = gain;
              }
            } catch (bridgeErr) {
              console.warn("Web Audio bridge fallback warning:", bridgeErr);
            }
          });
      }
    }

    // Video element: displays video for video calls (muted so mobile browsers never block autoplay)
    if (remoteVideoRef.current && callTypeRef.current === "video") {
      if (remoteVideoRef.current.srcObject !== stream) {
        remoteVideoRef.current.srcObject = stream;
      }
      remoteVideoRef.current.volume = 1.0;
      remoteVideoRef.current.muted = true; // Muted video so browser allows instant video stream
      const videoPlay = remoteVideoRef.current.play();
      if (videoPlay !== undefined) {
        videoPlay.catch((e) => {
          console.warn("Video element autoplay restricted:", e);
        });
      }
    }
  }, []);

  // Manually enable audio if autoplay was blocked by browser
  const enableAudio = useCallback(() => {
    resumeAudioContext();
    if (remoteAudioRef.current) {
      remoteAudioRef.current.muted = false;
      remoteAudioRef.current.play().catch(() => {});
    }
    if (remoteVideoRef.current && callType === "video") {
      remoteVideoRef.current.muted = true;
      remoteVideoRef.current.play().catch(() => {});
    }
    if (remoteStreamRef.current && remoteStreamRef.current.getAudioTracks().length > 0) {
      try {
        const ctx = resumeAudioContext();
        if (ctx && !audioSourceNodeRef.current) {
          const source = ctx.createMediaStreamSource(remoteStreamRef.current);
          const gain = ctx.createGain();
          gain.gain.setValueAtTime(callVolumeRef.current, ctx.currentTime);
          source.connect(gain);
          gain.connect(ctx.destination);
          audioSourceNodeRef.current = source;
          audioGainNodeRef.current = gain;
        }
      } catch (e) {}
    }
    setAudioBlocked(false);
  }, [callType]);

  // Sync video elements whenever refs or streams become available
  useEffect(() => {
    if (localVideoRef.current && localStream) {
      if (localVideoRef.current.srcObject !== localStream) {
        localVideoRef.current.srcObject = localStream;
      }
    }
  }, [localStream]);

  useEffect(() => {
    if (remoteStream) {
      if (remoteVideoRef.current && callType === "video") {
        if (remoteVideoRef.current.srcObject !== remoteStream) {
          remoteVideoRef.current.srcObject = remoteStream;
        }
        remoteVideoRef.current.muted = true;
        remoteVideoRef.current.play().catch((e) => {
          console.warn("Autoplay blocked on remote video:", e);
        });
      }
      if (remoteAudioRef.current) {
        if (remoteAudioRef.current.srcObject !== remoteStream) {
          remoteAudioRef.current.srcObject = remoteStream;
        }
        remoteAudioRef.current.volume = callVolumeRef.current;
        remoteAudioRef.current.muted = false;
        remoteAudioRef.current.play().then(() => {
          setAudioBlocked(false);
        }).catch((e) => {
          console.warn("Autoplay blocked on remote audio:", e);
          setAudioBlocked(true);
        });
      }
    }
  }, [remoteStream, callType]);

  // Trigger ICE restart & SDP renegotiation on network changes / transient drops
  const triggerIceRestart = useCallback(async () => {
    const pc = peerConnectionRef.current;
    const targetUser = callUserRef.current;
    if (!pc || !socket || !targetUser?._id || iceRestartInFlightRef.current) return;
    if (pc.signalingState !== "stable" && typeof pc.restartIce !== "function") return;
    iceRestartInFlightRef.current = true;
    try {
      if (typeof pc.restartIce === "function") {
        pc.restartIce();
      }
      if (isCallerRef.current) {
        const offer = await pc.createOffer({ iceRestart: true });
        await pc.setLocalDescription(offer);
        socket.emit("callRenegotiate", {
          to: targetUser._id,
          signal: offer,
        });
      }
    } catch (err) {
      console.warn("ICE restart error:", err);
      iceRestartInFlightRef.current = false;
    }
  }, [socket]);

  // Shared RTCPeerConnection builder for caller & callee
  const createCallPeerConnection = useCallback(
    (targetUserId, iceConfig, stream) => {
      const pc = new RTCPeerConnection(iceConfig || DEFAULT_STUN_CONFIG);
      peerConnectionRef.current = pc;

      stream.getTracks().forEach((track) => {
        pc.addTrack(track, stream);
      });

      pc.ontrack = (event) => {
        const incomingStream =
          event.streams && event.streams[0]
            ? event.streams[0]
            : new MediaStream([event.track]);

        remoteStreamRef.current = incomingStream;
        setRemoteStream(incomingStream);
        attachRemoteStream(incomingStream);

        event.track.onunmute = () => {
          if (remoteAudioRef.current) {
            remoteAudioRef.current.play().catch(() => {});
          }
        };
      };

      const handleNetworkState = () => {
        const iceState = pc.iceConnectionState;
        const connState = pc.connectionState;
        if (
          iceState === "connected" ||
          iceState === "completed" ||
          connState === "connected"
        ) {
          if (reconnectFailTimerRef.current) {
            clearTimeout(reconnectFailTimerRef.current);
            reconnectFailTimerRef.current = null;
          }
          iceRestartInFlightRef.current = false;
          setCallStatus("Connected");
        } else if (
          iceState === "disconnected" ||
          iceState === "failed" ||
          connState === "disconnected" ||
          connState === "failed"
        ) {
          if (callActiveRef.current) {
            setCallStatus("Reconnecting...");
            if (!reconnectFailTimerRef.current) {
              reconnectFailTimerRef.current = setTimeout(() => {
                reconnectFailTimerRef.current = null;
                if (
                  peerConnectionRef.current &&
                  (peerConnectionRef.current.iceConnectionState === "failed" ||
                    peerConnectionRef.current.iceConnectionState === "disconnected" ||
                    peerConnectionRef.current.connectionState === "failed")
                ) {
                  toast.error("Call disconnected due to network failure.");
                  endCall();
                }
              }, NETWORK_RECOVERY_TIMEOUT_MS);
            }
            if (iceState === "failed" || connState === "failed") {
              triggerIceRestart();
            } else {
              setTimeout(() => {
                if (
                  peerConnectionRef.current === pc &&
                  (pc.iceConnectionState === "disconnected" ||
                    pc.connectionState === "disconnected")
                ) {
                  triggerIceRestart();
                }
              }, 2000);
            }
          }
        }
      };

      pc.oniceconnectionstatechange = handleNetworkState;
      pc.onconnectionstatechange = handleNetworkState;

      pc.onicecandidate = (event) => {
        if (event.candidate && socket && targetUserId) {
          socket.emit("iceCandidate", {
            to: targetUserId,
            candidate: event.candidate,
          });
        }
      };

      return pc;
    },
    [socket, attachRemoteStream, triggerIceRestart, endCall]
  );

  // Start outgoing call
  const startCall = async ({ user, type = "audio" }) => {
    if (!user?._id) return;
    if (callActiveRef.current) {
      toast("You already have an active call.", { icon: "📞" });
      return;
    }
    if (user._id === "meta-ai") {
      toast("Meta AI is a text assistant!", { icon: "🤖" });
      return;
    }

    const isFriend = otherUsers?.some((u) => u._id === user._id);
    if (!isFriend) {
      toast.error("🔒 Calling is locked. You can only call accepted friends!");
      return;
    }

    if (!socket || !socket.connected) {
      toast.error("Unable to place call: network offline.");
      return;
    }

    const attemptId = ++callAttemptIdRef.current;
    isCallerRef.current = true;
    callTypeRef.current = type;
    callActiveRef.current = true;

    unlockAudioContext();
    if (remoteAudioRef.current) {
      remoteAudioRef.current.muted = false;
      remoteAudioRef.current.play().catch(() => {});
    }

    setCallUser(user);
    setCallType(type);
    setIsVideoOff(type === "audio");
    setCallStatus("Calling...");
    setCallActive(true);
    setIsIncoming(false);
    setCallSeconds(0);
    setAudioBlocked(false);
    candidateQueueRef.current = [];
    remoteStreamRef.current = new MediaStream();

    // If demo contact, simulate connection with voice greeting test!
    const isDemo = user._id?.startsWith("demo-contact");
    if (isDemo) {
      startOutgoingRingtone();
      await getUserMediaStream(type, attemptId);
      setTimeout(() => {
        if (attemptId !== callAttemptIdRef.current) return;
        stopCallSounds();
        playCallConnectedTone();
        setCallStatus("Connected");
        toast.success(`Connected with ${user.fullName}`);

        if (typeof window !== "undefined" && "speechSynthesis" in window) {
          window.speechSynthesis.cancel();
          const greeting = new SpeechSynthesisUtterance(
            `Hello ${authUser?.fullName || "there"}! Got your call. Your audio calling, microphone, and speakers are working great!`
          );
          greeting.lang = "en-US";
          greeting.rate = 1.0;
          window.speechSynthesis.speak(greeting);
        }
      }, 2500);
      return;
    }

    // Real WebRTC peer connection
    startOutgoingRingtone();
    const [mediaResult, iceConfig] = await Promise.all([
      getUserMediaStream(type, attemptId),
      getIceServers(),
    ]);
    if (!mediaResult || attemptId !== callAttemptIdRef.current) {
      cleanupCall();
      return;
    }

    const { stream, cameraUnavailable } = mediaResult;
    const pc = createCallPeerConnection(user._id, iceConfig, stream);

    // Create and send SDP Offer
    try {
      const offer = await pc.createOffer({
        offerToReceiveAudio: true,
        offerToReceiveVideo: type === "video",
      });
      await pc.setLocalDescription(offer);
      if (attemptId !== callAttemptIdRef.current) {
        cleanupCall();
        return;
      }

      socket.emit("callUser", {
        userToCall: user._id,
        signalData: offer,
        callType: type,
      });

      if (cameraUnavailable) {
        socket.emit("callMediaState", {
          to: user._id,
          isVideoOff: true,
          isMuted: false,
        });
      }

      ringTimeoutRef.current = setTimeout(() => {
        if (
          attemptId === callAttemptIdRef.current &&
          callActiveRef.current &&
          peerConnectionRef.current?.iceConnectionState !== "connected" &&
          peerConnectionRef.current?.iceConnectionState !== "completed"
        ) {
          toast("No answer", { icon: "📵" });
          endCall();
        }
      }, OUTGOING_RING_TIMEOUT_MS);
    } catch (err) {
      console.error("Error creating WebRTC offer:", err);
      cleanupCall();
    }
  };

  // Accept incoming call
  const acceptIncomingCall = async () => {
    stopCallSounds();
    unlockAudioContext();
    if (remoteAudioRef.current) {
      remoteAudioRef.current.muted = false;
      remoteAudioRef.current.play().catch(() => {});
    }

    const targetUser = callUserRef.current;
    const signal = incomingSignalRef.current;
    if (!targetUser || !signal) {
      cleanupCall();
      return;
    }

    const attemptId = ++callAttemptIdRef.current;
    isCallerRef.current = false;

    setIsIncoming(false);
    setCallStatus("Connecting...");
    setAudioBlocked(false);
    remoteStreamRef.current = new MediaStream();

    const [mediaResult, iceConfig] = await Promise.all([
      getUserMediaStream(callTypeRef.current, attemptId),
      getIceServers(),
    ]);
    if (!mediaResult || attemptId !== callAttemptIdRef.current) {
      declineIncomingCall();
      return;
    }

    const { stream, cameraUnavailable } = mediaResult;
    const pc = createCallPeerConnection(targetUser._id, iceConfig, stream);

    try {
      await pc.setRemoteDescription(new RTCSessionDescription(signal));
      await flushCandidateQueue(pc);

      const answer = await pc.createAnswer({
        offerToReceiveAudio: true,
        offerToReceiveVideo: callTypeRef.current === "video",
      });
      await pc.setLocalDescription(answer);
      if (attemptId !== callAttemptIdRef.current) {
        declineIncomingCall();
        return;
      }

      socket.emit("answerCall", {
        to: targetUser._id,
        signal: answer,
      });

      if (cameraUnavailable) {
        socket.emit("callMediaState", {
          to: targetUser._id,
          isVideoOff: true,
          isMuted: false,
        });
      }

      setCallStatus("Connected");
    } catch (err) {
      console.error("Error answering call:", err);
      cleanupCall();
    }
  };

  // Toggle Mute
  const toggleMute = () => {
    if (localStreamRef.current) {
      const audioTracks = localStreamRef.current.getAudioTracks();
      audioTracks.forEach((t) => {
        t.enabled = !t.enabled;
      });
      const nextMuted = !isMuted;
      setIsMuted(nextMuted);
      if (socket && callUserRef.current?._id) {
        socket.emit("callMediaState", {
          to: callUserRef.current._id,
          isVideoOff,
          isMuted: nextMuted,
        });
      }
    }
  };

  // Toggle Video
  const toggleVideo = () => {
    if (localStreamRef.current) {
      const videoTracks = localStreamRef.current.getVideoTracks();
      if (videoTracks.length > 0) {
        videoTracks.forEach((t) => {
          t.enabled = !t.enabled;
        });
        const nextVideoOff = !isVideoOff;
        setIsVideoOff(nextVideoOff);
        if (socket && callUserRef.current?._id) {
          socket.emit("callMediaState", {
            to: callUserRef.current._id,
            isVideoOff: nextVideoOff,
            isMuted,
          });
        }
      }
    }
  };

  // Switch Camera (Front Camera <-> Back/Rear Camera)
  const switchCamera = async () => {
    if (callType !== "video" || !localStreamRef.current) return;
    if (!navigator?.mediaDevices?.getUserMedia) {
      toast.error("Camera access requires HTTPS!");
      return;
    }

    const nextMode = facingModeRef.current === "user" ? "environment" : "user";
    try {
      let newStream = null;
      try {
        newStream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: nextMode },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
        });
      } catch (err1) {
        newStream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: nextMode },
        });
      }

      const newTrack = newStream.getVideoTracks()[0];
      if (!newTrack) {
        toast.error("Could not switch camera.");
        return;
      }

      // Stop old video track
      const oldTrack = localStreamRef.current.getVideoTracks()[0];
      if (oldTrack) {
        oldTrack.stop();
        localStreamRef.current.removeTrack(oldTrack);
      }

      // Add new track to existing local stream
      localStreamRef.current.addTrack(newTrack);

      // Seamlessly replace track on WebRTC peer connection
      if (peerConnectionRef.current) {
        const senders = peerConnectionRef.current.getSenders();
        const videoSender = senders.find((s) => s.track && s.track.kind === "video");
        if (videoSender) {
          await videoSender.replaceTrack(newTrack);
        }
      }

      // Refresh local video element
      if (localVideoRef.current) {
        localVideoRef.current.srcObject = localStreamRef.current;
      }

      facingModeRef.current = nextMode;
      setFacingMode(nextMode);
      setLocalStream(new MediaStream(localStreamRef.current.getTracks()));
      toast.success(
        nextMode === "environment"
          ? "Switched to Back Camera 📸"
          : "Switched to Front Camera 🤳"
      );
    } catch (err) {
      console.error("Camera flip error:", err);
      toast.error("Back camera not available or permission denied.");
    }
  };

  // Live call duration timer
  useEffect(() => {
    let timer = null;
    if (callActive && callStatus === "Connected") {
      timer = setInterval(() => {
        setCallSeconds((prev) => prev + 1);
      }, 1000);
    }
    return () => {
      if (timer) clearInterval(timer);
    };
  }, [callActive, callStatus]);

  // Socket listeners for WebRTC signaling
  useEffect(() => {
    if (!socket) return;

    // Incoming Call received
    const handleIncomingCall = ({ signal, from, callType: incomingType }) => {
      if (callActiveRef.current) {
        socket.emit("rejectCall", { to: from._id });
        return;
      }

      const nextType = incomingType || "audio";
      callTypeRef.current = nextType;
      callActiveRef.current = true;
      isCallerRef.current = false;
      setCallUser(from);
      setCallType(nextType);
      setIsVideoOff(nextType === "audio");
      incomingSignalRef.current = signal;
      candidateQueueRef.current = [];
      setCallActive(true);
      setIsIncoming(true);
      setCallStatus("Incoming Call...");
      startIncomingRingtone();
    };

    // Caller receives accepted answer
    const handleCallAccepted = async ({ signal }) => {
      if (ringTimeoutRef.current) {
        clearTimeout(ringTimeoutRef.current);
        ringTimeoutRef.current = null;
      }
      stopCallSounds();
      setCallStatus("Connected");
      if (remoteAudioRef.current) {
        remoteAudioRef.current.muted = false;
        remoteAudioRef.current.play().catch(() => {});
      }
      if (peerConnectionRef.current && signal) {
        try {
          await peerConnectionRef.current.setRemoteDescription(
            new RTCSessionDescription(signal)
          );
          await flushCandidateQueue(peerConnectionRef.current);
        } catch (e) {
          console.error("Error setting remote description on accept:", e);
        }
      }
    };

    // ICE Restart renegotiation (offer -> answer)
    const handleCallRenegotiate = async ({ from, signal }) => {
      const pc = peerConnectionRef.current;
      if (!pc || !signal || !from) return;
      try {
        await pc.setRemoteDescription(new RTCSessionDescription(signal));
        await flushCandidateQueue(pc);
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        socket.emit("callRenegotiateAnswer", {
          to: from,
          signal: answer,
        });
      } catch (err) {
        console.error("Error handling callRenegotiate:", err);
      }
    };

    const handleCallRenegotiateAnswer = async ({ signal }) => {
      const pc = peerConnectionRef.current;
      if (!pc || !signal) return;
      try {
        await pc.setRemoteDescription(new RTCSessionDescription(signal));
        await flushCandidateQueue(pc);
        iceRestartInFlightRef.current = false;
      } catch (err) {
        console.error("Error handling callRenegotiateAnswer:", err);
        iceRestartInFlightRef.current = false;
      }
    };

    // ICE Candidate exchange
    const handleIceCandidate = async ({ candidate }) => {
      if (!candidate) return;
      const pc = peerConnectionRef.current;
      if (pc && pc.remoteDescription && pc.remoteDescription.type) {
        try {
          await pc.addIceCandidate(new RTCIceCandidate(candidate));
        } catch (e) {
          console.error("Error adding received ICE candidate:", e);
        }
      } else {
        candidateQueueRef.current.push(candidate);
      }
    };

    // Call Ended by remote peer
    const handleCallEnded = () => {
      toast("Call ended", { icon: "📞" });
      cleanupCall();
    };

    // Call Rejected by remote peer
    const handleCallRejected = () => {
      stopCallSounds();
      setCallStatus("Call Declined");
      toast.error("Call was declined.");
      setTimeout(cleanupCall, 1200);
    };

    // Multi-tab sync: call handled in another tab
    const handleCallHandledElsewhere = () => {
      if (callActiveRef.current) {
        cleanupCall();
      }
    };

    // Target user offline / busy / collision / unauthorized
    const handleCallUnavailable = ({ message }) => {
      stopCallSounds();
      toast.error(message || "User is unavailable.");
      cleanupCall();
    };

    // Remote user toggled Camera On/Off or Mic Mute/Unmute
    const handleCallMediaState = ({ isVideoOff: rVideoOff, isMuted: rMuted }) => {
      setIsRemoteVideoOff(Boolean(rVideoOff));
      setIsRemoteMuted(Boolean(rMuted));
    };

    const handleSocketReconnect = () => {
      if (
        callActiveRef.current &&
        peerConnectionRef.current &&
        ["disconnected", "failed"].includes(peerConnectionRef.current.iceConnectionState)
      ) {
        triggerIceRestart();
      }
    };

    socket.on("incomingCall", handleIncomingCall);
    socket.on("callAccepted", handleCallAccepted);
    socket.on("callRenegotiate", handleCallRenegotiate);
    socket.on("callRenegotiateAnswer", handleCallRenegotiateAnswer);
    socket.on("iceCandidate", handleIceCandidate);
    socket.on("callEnded", handleCallEnded);
    socket.on("callRejected", handleCallRejected);
    socket.on("callHandledElsewhere", handleCallHandledElsewhere);
    socket.on("callUnavailable", handleCallUnavailable);
    socket.on("callMediaState", handleCallMediaState);
    socket.on("connect", handleSocketReconnect);

    return () => {
      socket.off("incomingCall", handleIncomingCall);
      socket.off("callAccepted", handleCallAccepted);
      socket.off("callRenegotiate", handleCallRenegotiate);
      socket.off("callRenegotiateAnswer", handleCallRenegotiateAnswer);
      socket.off("iceCandidate", handleIceCandidate);
      socket.off("callEnded", handleCallEnded);
      socket.off("callRejected", handleCallRejected);
      socket.off("callHandledElsewhere", handleCallHandledElsewhere);
      socket.off("callUnavailable", handleCallUnavailable);
      socket.off("callMediaState", handleCallMediaState);
      socket.off("connect", handleSocketReconnect);
    };
  }, [socket, cleanupCall, triggerIceRestart]);

  // Browser refresh / tab close / mobile screen wake / network recovery cleanup
  useEffect(() => {
    const handleUnload = () => {
      if (callActiveRef.current) {
        const target = callUserRef.current;
        if (socket && target?._id) {
          try {
            socket.emit("endCall", { to: target._id });
          } catch {}
        }
        cleanupCall();
      }
    };

    const handleOnline = () => {
      if (
        callActiveRef.current &&
        peerConnectionRef.current &&
        ["disconnected", "failed"].includes(peerConnectionRef.current.iceConnectionState)
      ) {
        triggerIceRestart();
      }
    };

    const handleVisibility = () => {
      if (document.visibilityState === "visible" && callActiveRef.current) {
        resumeAudioContext();
        if (remoteAudioRef.current) {
          remoteAudioRef.current.play().catch(() => {});
        }
      }
    };

    window.addEventListener("beforeunload", handleUnload);
    window.addEventListener("pagehide", handleUnload);
    window.addEventListener("online", handleOnline);
    document.addEventListener("visibilitychange", handleVisibility);

    return () => {
      window.removeEventListener("beforeunload", handleUnload);
      window.removeEventListener("pagehide", handleUnload);
      window.removeEventListener("online", handleOnline);
      document.removeEventListener("visibilitychange", handleVisibility);
      cleanupCall();
    };
  }, [socket, cleanupCall, triggerIceRestart]);

  return (
    <CallContext.Provider
      value={{
        callActive,
        isIncoming,
        callUser,
        callType,
        callStatus,
        callSeconds,
        isMuted,
        isVideoOff,
        isRemoteVideoOff,
        isRemoteMuted,
        audioBlocked,
        micPermissionDenied,
        enableAudio,
        localStream,
        remoteStream,
        localVideoRef,
        remoteVideoRef,
        startCall,
        acceptIncomingCall,
        declineIncomingCall,
        endCall,
        toggleMute,
        toggleVideo,
        switchCamera,
        facingMode,
        callVolume,
        changeCallVolume,
      }}
    >
      {children}
      {/* Dedicated audio element for crystal-clear incoming voice call playback */}
      <audio ref={remoteAudioRef} autoPlay playsInline />
    </CallContext.Provider>
  );
};

export const useCall = () => {
  const context = useContext(CallContext);
  if (!context) {
    throw new Error("useCall must be used within a CallProvider");
  }
  return context;
};
