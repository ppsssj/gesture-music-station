// src/App.js
import React, { useEffect, useRef, useState } from "react";
import * as tf from "@tensorflow/tfjs";
import "@tensorflow/tfjs-backend-webgl";
import * as poseDetection from "@tensorflow-models/pose-detection";
import * as handPoseDetection from "@tensorflow-models/hand-pose-detection";
import "@mediapipe/hands";
import * as Tone from "tone";
import "./App.css";

function App() {
  const videoRef = useRef(null);
  const canvasRef = useRef(null);
  const rafIdRef = useRef(null);

  const detectorRef = useRef(null);      // 몸 포즈(MoveNet)
  const handDetectorRef = useRef(null);  // 손 포즈(MediaPipe Hands)
  const instrumentsRef = useRef(null);   // Tone.js 악기들

  const [running, setRunning] = useState(false);
  const [statusText, setStatusText] = useState("대기 중");
  const [activeGesture, setActiveGesture] = useState(null);
  const [fingerGesture, setFingerGesture] = useState(null);

  const lastTriggerRef = useRef({
    kick: 0,
    snare: 0,
    hat: 0,
    lead: 0,
  });

  const COOLDOWN = 250; // ms, 같은 제스처 최소 간격

  // -----------------------------
  // 1) 오디오 세팅 (Tone.js)
  // -----------------------------
  const setupAudio = async () => {
    await Tone.start();

    const kick = new Tone.MembraneSynth({
      pitchDecay: 0.05,
      octaves: 8,
      oscillator: { type: "sine" },
      envelope: { attack: 0.001, decay: 0.4, sustain: 0.01, release: 0.4 },
    }).toDestination();

    const snare = new Tone.NoiseSynth({
      noise: { type: "white" },
      envelope: { attack: 0.001, decay: 0.2, sustain: 0 },
    }).toDestination();

    const hat = new Tone.MetalSynth({
      frequency: 200,
      envelope: { attack: 0.001, decay: 0.1, release: 0.1 },
      harmonicity: 5.1,
      modulationIndex: 32,
      resonance: 4000,
      octaves: 1.5,
    }).toDestination();

    const lead = new Tone.Synth({
      oscillator: { type: "sawtooth" },
      envelope: { attack: 0.01, decay: 0.2, sustain: 0.1, release: 0.3 },
    }).toDestination();

    instrumentsRef.current = { kick, snare, hat, lead };
  };

  const triggerSound = (gestureId, options = {}) => {
    const instruments = instrumentsRef.current;
    if (!instruments) return;

    const now = Date.now();
    const last = lastTriggerRef.current[gestureId] ?? 0;
    if (now - last < COOLDOWN) return;
    lastTriggerRef.current[gestureId] = now;

    setActiveGesture(gestureId);

    switch (gestureId) {
      case "kick":
        instruments.kick.triggerAttackRelease("C1", "8n");
        break;
      case "snare":
        instruments.snare.triggerAttackRelease("16n");
        break;
      case "hat":
        instruments.hat.triggerAttackRelease("8n");
        break;
      case "lead": {
        const note = options.note || "C4";
        instruments.lead.triggerAttackRelease(note, "8n");
        break;
      }
      default:
        break;
    }
  };

  // -----------------------------
  // 2) 카메라 세팅
  // -----------------------------
  const setupCamera = async () => {
    const video = videoRef.current;
    if (!video) return;

    const stream = await navigator.mediaDevices.getUserMedia({
      video: { width: 640, height: 480 },
      audio: false,
    });
    video.srcObject = stream;

    return new Promise((resolve) => {
      video.onloadedmetadata = () => {
        video.play();
        resolve();
      };
    });
  };

  // -----------------------------
  // 3) 몸 포즈(MoveNet) 세팅
  // -----------------------------
  const setupBodyDetector = async () => {
    await tf.setBackend("webgl");
    await tf.ready();

    const model = poseDetection.SupportedModels.MoveNet;
    const detector = await poseDetection.createDetector(model, {
      modelType: poseDetection.movenet.modelType.SINGLEPOSE_LIGHTNING,
    });

    detectorRef.current = detector;
  };

  // -----------------------------
  // 4) 손 포즈(MediaPipe Hands) 세팅
  // -----------------------------
  const setupHandDetector = async () => {
    const model = handPoseDetection.SupportedModels.MediaPipeHands;
    const detectorConfig = {
      runtime: "mediapipe",
      modelType: "lite",
      maxHands: 1,
      solutionPath: "https://cdn.jsdelivr.net/npm/@mediapipe/hands",
    };
    const handDetector = await handPoseDetection.createDetector(
      model,
      detectorConfig
    );
    handDetectorRef.current = handDetector;
  };

  // -----------------------------
  // 5) 몸 제스처 판별 (드럼)
  // -----------------------------
  const detectBodyGestures = (keypoints, width, height) => {
    if (!keypoints || keypoints.length < 11) {
      setActiveGesture(null);
      return;
    }

    const getKP = (idx) =>
      keypoints[idx] && keypoints[idx].score > 0.4 ? keypoints[idx] : null;

    const nose = getKP(0);
    const leftWrist = getKP(9);
    const rightWrist = getKP(10);
    const leftShoulder = getKP(5);
    const rightShoulder = getKP(6);

    let detected = null;

    // 1) 오른손이 머리(코)보다 위 → 킥
    if (rightWrist && nose && rightWrist.y < nose.y - 20) {
      detected = "kick";
      triggerSound("kick");
    }
    // 2) 왼손이 화면 왼쪽 25% 영역 → 스네어
    else if (leftWrist && leftWrist.x < width * 0.25) {
      detected = "snare";
      triggerSound("snare");
    }
    // 3) 양손 거리 > 어깨폭 * 1.7 → 하이햇
    else if (leftWrist && rightWrist && leftShoulder && rightShoulder) {
      const shoulderDist = Math.abs(rightShoulder.x - leftShoulder.x);
      const handDist = Math.abs(rightWrist.x - leftWrist.x);
      if (handDist > shoulderDist * 1.7) {
        detected = "hat";
        triggerSound("hat");
      }
    }

    if (!detected) {
      // 몸 제스처는 없지만, 손가락 제스처가 있을 수 있으니 activeGesture를 무조건 null로 지우지는 않고 그대로 둠
      // 필요하면 여기서 setActiveGesture(null)를 호출해서 "몸 제스처 없음" 상태를 강제할 수도 있음.
    }
  };

  // -----------------------------
  // 6) 손가락 제스처 판별 (핀치 → 멜로디)
  // -----------------------------
  const detectFingerGestures = (hands, canvasWidth, canvasHeight) => {
    if (!hands || hands.length === 0) {
      setFingerGesture(null);
      return;
    }

    const hand = hands[0];
    const keypoints = hand.keypoints;
    if (!keypoints || keypoints.length < 9) {
      setFingerGesture(null);
      return;
    }

    // MediaPipe Hands: 4 = thumb_tip, 8 = index_finger_tip
    const thumbTip = keypoints[4];
    const indexTip = keypoints[8];

    if (!thumbTip || !indexTip) {
      setFingerGesture(null);
      return;
    }

    const dx = thumbTip.x - indexTip.x;
    const dy = thumbTip.y - indexTip.y;
    const dist = Math.sqrt(dx * dx + dy * dy);

    const normDist = dist / canvasHeight; // 화면 높이 기반 정규화
    const PINCH_THRESHOLD = 0.03; // 필요시 조정

    if (normDist < PINCH_THRESHOLD) {
      // 핀치 상태 → y 위치로 음정 결정
      const yNorm = thumbTip.y / canvasHeight; // 0(위) ~ 1(아래)

      const notes = ["C5", "B4", "A4", "G4", "F4", "E4", "D4", "C4"];
      const idx = Math.min(
        notes.length - 1,
        Math.max(0, Math.floor(yNorm * notes.length))
      );
      const note = notes[idx];

      setFingerGesture(`PINCH: ${note}`);
      triggerSound("lead", { note });
    } else {
      setFingerGesture(null);
    }
  };

  // -----------------------------
  // 7) 메인 렌더 루프
  // -----------------------------
  const renderLoop = async () => {
    const detector = detectorRef.current;
    const handDetector = handDetectorRef.current;
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!detector || !video || !canvas) return;

    const ctx = canvas.getContext("2d");

    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;

    // 비디오 프레임 그리기
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

    // 7-1) 몸 포즈 추정
    const poses = await detector.estimatePoses(video);
    if (poses && poses.length > 0) {
      const keypoints = poses[0].keypoints;

      // 관절 점 표시
      ctx.fillStyle = "rgba(255, 0, 0, 0.8)";
      keypoints.forEach((kp) => {
        if (kp.score > 0.4) {
          ctx.beginPath();
          ctx.arc(kp.x, kp.y, 4, 0, 2 * Math.PI);
          ctx.fill();
        }
      });

      // 몸 제스처 판별
      detectBodyGestures(keypoints, canvas.width, canvas.height);
    }

    // 7-2) 손 포즈 추정
    if (handDetector) {
      const hands = await handDetector.estimateHands(video);

      if (hands && hands.length > 0) {
        ctx.fillStyle = "rgba(0, 255, 255, 0.8)";
        hands.forEach((hand) => {
          (hand.keypoints || []).forEach((pt) => {
            ctx.beginPath();
            ctx.arc(pt.x, pt.y, 3, 0, 2 * Math.PI);
            ctx.fill();
          });
        });
      }

      detectFingerGestures(hands, canvas.width, canvas.height);
    }

    rafIdRef.current = requestAnimationFrame(renderLoop);
  };

  // -----------------------------
  // 8) Start 버튼 핸들러
  // -----------------------------
  const handleStart = async () => {
    if (running) return;

    try {
      setStatusText("오디오 초기화 중...");
      await setupAudio();

      setStatusText("카메라 초기화 중...");
      await setupCamera();

      setStatusText("몸 포즈 모델 로딩 중...");
      await setupBodyDetector();

      setStatusText("손 포즈 모델 로딩 중...");
      await setupHandDetector();

      setStatusText("실행 중: 제스처를 해보세요!");
      setRunning(true);
      renderLoop();
    } catch (e) {
      console.error(e);
      setStatusText("오류 발생: 콘솔 로그를 확인하세요.");
    }
  };

  // -----------------------------
  // 9) 정리(cleanup)
  // -----------------------------
  useEffect(() => {
    return () => {
      if (rafIdRef.current) cancelAnimationFrame(rafIdRef.current);

      if (videoRef.current && videoRef.current.srcObject) {
        const tracks = videoRef.current.srcObject.getTracks();
        tracks.forEach((t) => t.stop());
      }

      if (detectorRef.current) {
        detectorRef.current.dispose();
      }

      if (handDetectorRef.current) {
        handDetectorRef.current.dispose();
      }

      if (instrumentsRef.current) {
        Object.values(instrumentsRef.current).forEach(
          (inst) => inst.dispose && inst.dispose()
        );
      }
    };
  }, []);

  // -----------------------------
  // 10) UI용 표시 문자열
  // -----------------------------
  const renderGestureLabel = () => {
    if (!activeGesture) return "몸 제스처 없음";

    switch (activeGesture) {
      case "kick":
        return "오른손 ↑ : KICK";
      case "snare":
        return "왼손 ← : SNARE";
      case "hat":
        return "양손 ← → 벌리기 : HI-HAT";
      case "lead":
        return "손가락 PINCH : LEAD NOTE";
      default:
        return "";
    }
  };

  return (
    <div className="app">
      <header className="app-header">
        <h1>Gesture Music Station</h1>
        <p>몸 + 손가락 제스처로 드럼과 멜로디를 연주하는 실험용 UI</p>
      </header>

      <main className="app-main">
        <div className="video-panel">
          <div className="video-wrapper">
            <video ref={videoRef} className="hidden-video" />
            <canvas ref={canvasRef} className="pose-canvas" />
          </div>

          <div className="status-bar">
            <button className="primary-btn" onClick={handleStart}>
              {running ? "실행 중" : "Start (카메라 + 오디오 허용)"}
            </button>
            <div className="status-text">{statusText}</div>
          </div>
        </div>

        <aside className="info-panel">
          <h2>현재 몸 제스처</h2>
          <div className={`gesture-indicator ${activeGesture ? "active" : ""}`}>
            {renderGestureLabel()}
          </div>

          <h3>현재 손가락 제스처</h3>
          <div className="gesture-indicator">
            {fingerGesture || "손가락 제스처 인식 없음"}
          </div>

          <h3>몸 제스처 매핑</h3>
          <ul className="gesture-list">
            <li>
              <span className="badge kick">KICK</span>
              <span>오른손을 머리(코)보다 위로 올리면 킥 드럼</span>
            </li>
            <li>
              <span className="badge snare">SNARE</span>
              <span>왼손을 화면 왼쪽 25% 영역으로 보내면 스네어</span>
            </li>
            <li>
              <span className="badge hat">HI-HAT</span>
              <span>양손 간격이 어깨 폭보다 넓으면 하이햇</span>
            </li>
          </ul>

          <h3>손가락 제스처 매핑</h3>
          <ul className="gesture-list">
            <li>
              <span className="badge lead">LEAD</span>
              <span>
                엄지와 검지를 붙이면 핀치로 인식하고, 손의 높이에 따라 음계가
                바뀝니다 (C4 ~ C5).
              </span>
            </li>
          </ul>

          <h3>Tip</h3>
          <ul className="tips">
            <li>조명이 너무 어두우면 포즈 인식이 잘 안될 수 있습니다.</li>
            <li>웹캠 권한 허용 팝업이 뜨면 반드시 허용해 주세요.</li>
            <li>크롬이나 엣지 브라우저 사용을 권장합니다.</li>
          </ul>
        </aside>
      </main>
    </div>
  );
}

export default App;
