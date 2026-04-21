"use client";

import React, { useState, useRef, useCallback, useEffect, useMemo } from "react";
import { Camera, CheckCircle2 } from "lucide-react";
import QuickMessageSidebar from "@/components/QuickMessageSidebar";

type QualityLevel = "low" | "medium" | "high";

const QUALITY_UI: Record<
  QualityLevel,
  {
    label: string;
    badgeClass: string;
    dotClass: string;
    message: string;
  }
> = {
  low: {
    label: "Unstable",
    badgeClass: "border-red-400/60 bg-red-500/15 text-red-200",
    dotClass: "bg-red-400",
    message: "Hold still for a moment before capture.",
  },
  medium: {
    label: "Almost stable",
    badgeClass: "border-amber-400/60 bg-amber-500/15 text-amber-100",
    dotClass: "bg-amber-300",
    message: "Small movement detected. Keep the phone steady.",
  },
  high: {
    label: "Stable",
    badgeClass: "border-emerald-400/60 bg-emerald-500/15 text-emerald-100",
    dotClass: "bg-emerald-300",
    message: "Great stability. Capture now.",
  },
};

function toQualityLevel(stabilityScore: number): QualityLevel {
  if (stabilityScore >= 0.9) return "high";
  if (stabilityScore >= 0.72) return "medium";
  return "low";
}

const VIEWS = [
  {
    label: "Front View",
    instruction: "Look straight and smile so both upper and lower front teeth are visible.",
    feedback: "Keep your teeth centered. Show both upper and lower front teeth evenly.",
  },
  {
    label: "Left View",
    instruction: "Turn your head to the left so more of your left-side teeth are visible.",
    feedback: "Show mostly the left side of your teeth while keeping them inside the guide.",
  },
  {
    label: "Right View",
    instruction: "Turn your head to the right so more of your right-side teeth are visible.",
    feedback: "Show mostly the right side of your teeth while keeping them inside the guide.",
  },
  {
    label: "Upper Teeth",
    instruction: "Tilt your head up and open wide so the upper inner teeth are visible.",
    feedback: "Show mainly the upper inner teeth. The lower teeth should be less visible.",
  },
  {
    label: "Lower Teeth",
    instruction: "Tilt your head down and open wide so the lower inner teeth are visible.",
    feedback: "Show mainly the lower inner teeth. The upper teeth should be less visible.",
  },
] as const;

const TOTAL_STEPS = VIEWS.length;
const ANALYSIS_WIDTH = 64;
const ANALYSIS_HEIGHT = 48;
const ANALYSIS_SAMPLE_MS = 100;
const ANALYSIS_PIXEL_STRIDE = 2;

export default function ScanningFlow() {
  // Camera + capture state.
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const controlsRef = useRef<HTMLDivElement>(null);
  const [camReady, setCamReady] = useState(false);
  const [capturedImages, setCapturedImages] = useState<string[]>([]);
  const [currentStep, setCurrentStep] = useState(0);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [qualityLevel, setQualityLevel] = useState<QualityLevel>("medium");
  const [isSubmitted, setIsSubmitted] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitStatusText, setSubmitStatusText] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [focusControlsAfterStepChange, setFocusControlsAfterStepChange] = useState(false);

  const qualityLevelRef = useRef<QualityLevel>("medium");
  const analysisCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const analysisCtxRef = useRef<CanvasRenderingContext2D | null>(null);
  const analysisIntervalRef = useRef<number | null>(null);
  const prevFrameRef = useRef<Uint8ClampedArray | null>(null);
  const emaMotionRef = useRef(0);

  useEffect(() => {
    // Start camera on mount and keep stream reference for re-attach.
    async function startCamera() {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: "user" },
          audio: false,
        });
        streamRef.current = stream;

        if (videoRef.current) {
          videoRef.current.srcObject = streamRef.current;
          try {
            await videoRef.current.play();
          } catch {
            // Autoplay may be blocked in some browsers until user interaction.
          }
          setCameraError(null);
          setCamReady(true);
        }
      } catch (err) {
        console.error("Camera access denied", err);
        setCameraError("Camera access is required.");
      }
    }

    startCamera();

    return () => {
      streamRef.current?.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    };
  }, []);

  useEffect(() => {
    // Reattach stream when returning from dashboard mode to capture mode.
    if (currentStep >= TOTAL_STEPS) return;
    if (!camReady || !videoRef.current || !streamRef.current) return;

    if (videoRef.current.srcObject !== streamRef.current) {
      videoRef.current.srcObject = streamRef.current;
    }

    void videoRef.current.play().catch(() => {
      // Autoplay may require an additional user gesture on some devices.
    });
  }, [currentStep, camReady]);

  useEffect(() => {
    // Lightweight frame-difference analysis to derive stability quality color.
    if (!camReady || currentStep >= TOTAL_STEPS) {
      if (analysisIntervalRef.current !== null) {
        clearInterval(analysisIntervalRef.current);
        analysisIntervalRef.current = null;
      }
      return;
    }

    const video = videoRef.current;
    if (!video) return;

    if (!analysisCanvasRef.current) {
      const canvas = document.createElement("canvas");
      canvas.width = ANALYSIS_WIDTH;
      canvas.height = ANALYSIS_HEIGHT;
      analysisCanvasRef.current = canvas;
      analysisCtxRef.current = canvas.getContext("2d", { willReadFrequently: true });
    }

    const ctx = analysisCtxRef.current;
    if (!ctx || !analysisCanvasRef.current) return;

    const analyze = () => {
      const currentVideo = videoRef.current;
      if (!currentVideo || currentVideo.readyState < 2) {
        return;
      }

      ctx.drawImage(currentVideo, 0, 0, ANALYSIS_WIDTH, ANALYSIS_HEIGHT);
      const pixels = ctx.getImageData(0, 0, ANALYSIS_WIDTH, ANALYSIS_HEIGHT).data;

      let motion = 0;
      const prev = prevFrameRef.current;

      if (prev && prev.length === pixels.length) {
        let diffSum = 0;
        let samples = 0;

        for (let i = 0; i < pixels.length; i += ANALYSIS_PIXEL_STRIDE * 4) {
          const dr = Math.abs(pixels[i] - prev[i]);
          const dg = Math.abs(pixels[i + 1] - prev[i + 1]);
          const db = Math.abs(pixels[i + 2] - prev[i + 2]);
          diffSum += (dr + dg + db) / 3;
          samples += 1;
        }

        const normalizedDiff = diffSum / (samples * 255);
        // Faster EMA response so quality reacts promptly to movement.
        emaMotionRef.current = emaMotionRef.current * 0.6 + normalizedDiff * 0.4;
        motion = emaMotionRef.current * 0.7 + normalizedDiff * 0.3;
      }

      if (!prevFrameRef.current || prevFrameRef.current.length !== pixels.length) {
        prevFrameRef.current = new Uint8ClampedArray(pixels.length);
      }
      prevFrameRef.current.set(pixels);

      const stabilityScore = Math.max(0, Math.min(1, 1 - motion * 14));
      const nextLevel = toQualityLevel(stabilityScore);
      if (nextLevel !== qualityLevelRef.current) {
        qualityLevelRef.current = nextLevel;
        setQualityLevel(nextLevel);
      }
    };

    analyze();
    analysisIntervalRef.current = window.setInterval(analyze, ANALYSIS_SAMPLE_MS);

    return () => {
      if (analysisIntervalRef.current !== null) {
        clearInterval(analysisIntervalRef.current);
        analysisIntervalRef.current = null;
      }
      prevFrameRef.current = null;
      emaMotionRef.current = 0;
    };
  }, [camReady, currentStep]);

  useEffect(() => {
    // When user returns from dashboard to recapture, focus controls into view.
    if (!focusControlsAfterStepChange || currentStep >= TOTAL_STEPS) return;

    const id = window.setTimeout(() => {
      controlsRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
      setFocusControlsAfterStepChange(false);
    }, 80);

    return () => window.clearTimeout(id);
  }, [focusControlsAfterStepChange, currentStep]);

  const handleCapture = useCallback(() => {
    // Capture current frame and overwrite existing slot when recapturing.
    const video = videoRef.current;
    if (!video || currentStep >= TOTAL_STEPS) return;

    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;

    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.drawImage(video, 0, 0);
      const dataUrl = canvas.toDataURL("image/jpeg");
      setCapturedImages((prev) => {
        const next = [...prev];
        if (currentStep < next.length) {
          next[currentStep] = dataUrl;
        } else {
          next.push(dataUrl);
        }
        return next;
      });
      setCurrentStep((prev) => prev + 1);
      setIsSubmitted(false);
      setSubmitStatusText(null);
      setSubmitError(null);
    }
  }, [currentStep]);

  const handleBackFromComplete = useCallback(() => {
    setCurrentStep(TOTAL_STEPS - 1);
    setIsSubmitted(false);
    setIsSubmitting(false);
    setFocusControlsAfterStepChange(true);
  }, []);

  const handleSubmit = useCallback(async () => {
    // Submission triggers notification backend flow and shows result status.
    if (capturedImages.length < TOTAL_STEPS) {
      setSubmitError("Please capture all required scans before submitting.");
      return;
    }

    setIsSubmitting(true);
    setSubmitError(null);
    setSubmitStatusText(null);

    try {
      const response = await fetch("/api/notify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          status: "completed",
          userId: "clinic-default",
          captureCount: capturedImages.length,
          createScanIfMissing: true,
        }),
      });

      const payload = await response.json();
      if (!response.ok || !payload?.ok) {
        throw new Error(payload?.error || "Submit failed");
      }

      setIsSubmitted(true);
      setSubmitStatusText(
        `Submitted. Scan ${payload.scanId} -> Notification ${payload.notificationId} (${payload.dispatch}).`
      );
    } catch (err) {
      console.error("Submit failed:", err);
      setSubmitError(err instanceof Error ? err.message : "Submit failed");
      setIsSubmitted(false);
    } finally {
      setIsSubmitting(false);
    }
  }, [capturedImages.length]);

  const handleSelectFrame = useCallback(
    (index: number) => {
      // Allow navigation back to previously captured frames for retake.
      if (index >= 0 && index < capturedImages.length) {
        setCurrentStep(index);
        setIsSubmitted(false);
      }
    },
    [capturedImages.length]
  );

  const activeView = currentStep < TOTAL_STEPS ? VIEWS[currentStep] : null;
  const feedback = cameraError ?? activeView?.feedback ?? "Align your teeth inside the guide.";

  const guideElement = useMemo(() => {
    switch (currentStep) {
      case 0:
        return <FrontGuide />;
      case 1:
        return <LeftGuide />;
      case 2:
        return <RightGuide />;
      case 3:
        return <UpperGuide />;
      case 4:
        return <LowerGuide />;
      default:
        return null;
    }
  }, [currentStep]);

  const overlaySizeClass =
    currentStep === 0
      ? "w-[58%] max-w-[235px] -translate-y-2"
      : currentStep === 1 || currentStep === 2
        ? "w-[78%] max-w-[330px]"
        : "w-[72%] max-w-[300px]";

  const quality = QUALITY_UI[qualityLevel];
  const isCaptureMode = currentStep < TOTAL_STEPS;

  return (
    <div className="flex flex-col items-center bg-black min-h-screen text-white">
      <div className="p-4 w-full bg-zinc-900 border-b border-zinc-800 flex justify-between">
        <h1 className="font-bold text-blue-400">DentalScan AI</h1>
        <span className="text-xs text-zinc-500">
          Step {Math.min(currentStep + 1, TOTAL_STEPS)}/{TOTAL_STEPS}
        </span>
      </div>

      <div
        className={
          isCaptureMode
            ? "relative w-full max-w-md aspect-[3/4] bg-zinc-950 overflow-hidden flex items-center justify-center"
            : "w-full max-w-6xl p-4"
        }
      >
        {isCaptureMode ? (
          <>
            <video
              ref={videoRef}
              autoPlay
              playsInline
              muted
              className="w-full h-full object-cover"
            />

            <div className="absolute inset-0 bg-black/15" />

            <div className="absolute inset-0 pointer-events-none flex items-center justify-center">
              <div className={overlaySizeClass}>{guideElement}</div>
            </div>

            <div className="absolute top-4 left-4 right-4 rounded-2xl border border-white/10 bg-black/40 px-4 py-3 backdrop-blur-sm">
              <p className="text-[11px] uppercase tracking-[0.16em] text-blue-300">
                Live guidance
              </p>
              <div
                className={`mt-2 inline-flex items-center gap-2 rounded-full border px-2.5 py-1 text-xs font-medium ${quality.badgeClass}`}
              >
                <span className={`h-2 w-2 rounded-full ${quality.dotClass}`} />
                Quality: {quality.label}
              </div>
              <p className="mt-1 text-sm text-white">{feedback}</p>
              <p className="mt-1 text-xs text-zinc-300">{quality.message}</p>
            </div>

            <div className="absolute bottom-10 left-0 right-0 p-6 bg-gradient-to-t from-black via-black/85 to-transparent text-center">
              <p className="text-base font-semibold">{activeView?.label}</p>
              <p className="mt-1 text-sm text-zinc-300">
                {activeView?.instruction}
              </p>
            </div>
          </>
        ) : (
          <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_360px]">
            <div className="rounded-2xl border border-zinc-800 bg-zinc-950 p-6">
              <CheckCircle2 size={44} className="text-green-500 mb-4" />
              <h2 className="text-2xl font-bold">Scan Result Dashboard</h2>
              <p className="text-zinc-400 mt-2">
                {isSubmitted ? "Results submitted." : "Review your scans, then submit."}
              </p>
              {submitStatusText && (
                <p className="mt-3 text-xs text-emerald-300">{submitStatusText}</p>
              )}
              {submitError && <p className="mt-3 text-xs text-red-300">{submitError}</p>}
              {!isSubmitted && (
                <div className="mt-6 flex items-center gap-3">
                  <button
                    onClick={handleBackFromComplete}
                    className="rounded-lg border border-zinc-600 px-4 py-2 text-sm font-medium text-zinc-100 hover:bg-zinc-800"
                  >
                    Back
                  </button>
                  <button
                    onClick={handleSubmit}
                    disabled={isSubmitting}
                    className="rounded-lg bg-blue-500 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-400 disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {isSubmitting ? "Submitting..." : "Submit"}
                  </button>
                </div>
              )}
              <p className="mt-4 text-xs text-zinc-500">
                Completed captures: {capturedImages.length}/{TOTAL_STEPS}
              </p>
            </div>
            <div>
              <QuickMessageSidebar patientId="patient-default" />
            </div>
          </div>
        )}
      </div>

      <div ref={controlsRef} className="py-4 w-full flex justify-center">
        {currentStep < TOTAL_STEPS && (
          <button
            onClick={handleCapture}
            disabled={!camReady}
            className="w-20 h-20 rounded-full border-4 border-white flex items-center justify-center active:scale-90 transition-transform disabled:opacity-50"
          >
            <div className="w-16 h-16 rounded-full bg-white flex items-center justify-center">
              <Camera className="text-black" />
            </div>
          </button>
        )}
      </div>

      {!isSubmitted && (
        <div className="flex gap-2 p-4 overflow-x-auto w-full">
          {VIEWS.map((v, i) => (
            <button
              key={i}
              type="button"
              onClick={() => handleSelectFrame(i)}
              disabled={i >= capturedImages.length}
              className={`w-16 h-20 rounded border-2 shrink-0 ${i === currentStep
                ? "border-blue-500 bg-blue-500/10"
                : i < currentStep
                  ? "border-green-500/40 bg-green-500/10"
                  : "border-zinc-800"
                } ${i < capturedImages.length ? "cursor-pointer" : "cursor-not-allowed"} disabled:opacity-85`}
            >
              {capturedImages[i] ? (
                <img
                  src={capturedImages[i]}
                  alt={v.label}
                  className="w-full h-full object-cover"
                />
              ) : (
                <div className="w-full h-full flex flex-col items-center justify-center text-[10px] text-zinc-700 px-1 text-center">
                  <span>{i + 1}</span>
                </div>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/* =========================
   OVERLAY GUIDES
========================= */

function GuideShell({ children }: { children: React.ReactNode }) {
  return (
    <svg
      viewBox="0 0 1000 700"
      className="w-full h-auto"
      xmlns="http://www.w3.org/2000/svg"
    >
      {children}
    </svg>
  );
}

const WHITE = "rgba(255,255,255,0.96)";
const BLUE = "#2f9bff";

function FrontGuide() {
  return (
    <GuideShell>
      <g fill="none" strokeLinecap="round" strokeLinejoin="round">
        <rect
          x="90"
          y="165"
          width="820"
          height="330"
          rx="165"
          stroke={WHITE}
          strokeWidth="4.5"
        />

        <line x1="500" y1="135" x2="500" y2="530" stroke={BLUE} strokeWidth="4" />
        <line x1="35" y1="285" x2="965" y2="285" stroke={BLUE} strokeWidth="3.5" />
        <line x1="35" y1="355" x2="965" y2="355" stroke={BLUE} strokeWidth="3.5" />

        <g stroke={WHITE} strokeWidth="3.2">
          <path d="M95 245 Q82 267 87 308 Q95 336 118 336 Q132 334 137 316 L139 264 Q136 246 122 240 Q106 238 95 245 Z" />
          <path d="M126 232 Q109 252 114 304 Q121 334 149 338 Q166 337 171 315 L172 255 Q168 236 150 229 Q136 227 126 232 Z" />
          <path d="M170 218 Q146 236 151 304 Q159 339 193 344 Q214 344 220 319 L222 245 Q217 224 196 216 Q181 213 170 218 Z" />
          <path d="M222 202 Q190 222 196 307 Q204 347 245 353 Q268 352 276 323 L278 230 Q272 207 248 199 Q233 196 222 202 Z" />
          <path d="M283 190 Q250 210 256 307 Q263 353 306 359 Q332 359 340 327 L342 216 Q337 193 311 186 Q295 183 283 190 Z" />
          <path d="M355 177 Q323 193 328 308 Q335 357 385 364 Q413 364 421 329 L423 201 Q417 180 391 173 Q372 170 355 177 Z" />
          <path d="M454 170 Q420 184 425 312 Q432 364 488 370 Q520 370 528 331 L529 194 Q522 174 495 167 Q472 164 454 170 Z" />
          <path d="M546 170 Q579 184 575 312 Q568 364 512 370 Q480 370 472 331 L471 194 Q478 174 505 167 Q528 164 546 170 Z" />
          <path d="M645 177 Q677 193 672 308 Q665 357 615 364 Q587 364 579 329 L577 201 Q583 180 609 173 Q628 170 645 177 Z" />
          <path d="M717 190 Q750 210 744 307 Q737 353 694 359 Q668 359 660 327 L658 216 Q663 193 689 186 Q705 183 717 190 Z" />
          <path d="M778 202 Q810 222 804 307 Q796 347 755 353 Q732 352 724 323 L722 230 Q728 207 752 199 Q767 196 778 202 Z" />
          <path d="M830 218 Q854 236 849 304 Q841 339 807 344 Q786 344 780 319 L778 245 Q783 224 804 216 Q819 213 830 218 Z" />
          <path d="M874 232 Q891 252 886 304 Q879 334 851 338 Q834 337 829 315 L828 255 Q832 236 850 229 Q864 227 874 232 Z" />
          <path d="M905 245 Q918 267 913 308 Q905 336 882 336 Q868 334 863 316 L861 264 Q864 246 878 240 Q894 238 905 245 Z" />
        </g>

        <g stroke={WHITE} strokeWidth="3.2">
          <path d="M103 337 Q89 352 94 392 Q101 425 126 430 Q141 430 147 412 L148 360 Q144 343 129 336 Q113 333 103 337 Z" />
          <path d="M141 334 Q123 347 128 399 Q134 435 161 441 Q178 441 185 421 L186 356 Q182 340 164 332 Q150 329 141 334 Z" />
          <path d="M188 331 Q163 346 168 412 Q174 448 205 456 Q226 457 234 433 L236 354 Q232 337 210 329 Q198 326 188 331 Z" />
          <path d="M239 330 Q210 343 214 426 Q220 462 255 470 Q277 470 286 444 L288 352 Q283 336 260 328 Q249 325 239 330 Z" />
          <path d="M293 331 Q262 346 266 435 Q272 472 310 482 Q335 482 344 452 L345 356 Q340 339 316 330 Q304 327 293 331 Z" />
          <path d="M356 333 Q325 344 330 447 Q336 487 376 497 Q404 497 413 463 L414 355 Q409 339 385 331 Q369 327 356 333 Z" />
          <path d="M430 334 Q401 344 404 455 Q409 498 448 508 Q474 508 484 471 L485 357 Q480 341 457 332 Q443 329 430 334 Z" />
          <path d="M570 334 Q599 344 596 455 Q591 498 552 508 Q526 508 516 471 L515 357 Q520 341 543 332 Q557 329 570 334 Z" />
          <path d="M644 333 Q675 344 670 447 Q664 487 624 497 Q596 497 587 463 L586 355 Q591 339 615 331 Q631 327 644 333 Z" />
          <path d="M707 331 Q738 346 734 435 Q728 472 690 482 Q665 482 656 452 L655 356 Q660 339 684 330 Q696 327 707 331 Z" />
          <path d="M761 330 Q790 343 786 426 Q780 462 745 470 Q723 470 714 444 L712 352 Q717 336 740 328 Q751 325 761 330 Z" />
          <path d="M812 331 Q837 346 832 412 Q826 448 795 456 Q774 457 766 433 L764 354 Q768 337 790 329 Q802 326 812 331 Z" />
          <path d="M859 334 Q877 347 872 399 Q866 435 839 441 Q822 441 815 421 L814 356 Q818 340 836 332 Q850 329 859 334 Z" />
          <path d="M897 337 Q911 352 906 392 Q899 425 874 430 Q859 430 853 412 L852 360 Q856 343 871 336 Q887 333 897 337 Z" />
        </g>
      </g>
    </GuideShell>
  );
}

function LeftGuide() {
  return (
    <GuideShell>
      <g fill="none" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="500" cy="330" r="220" stroke={WHITE} strokeWidth="4.5" />

        {/* blue side guide */}
        <path
          d="M220 245 Q410 190 700 205 Q785 210 860 228"
          stroke={BLUE}
          strokeWidth="4"
        />
        <path
          d="M245 430 Q455 482 705 455 Q795 445 865 390"
          stroke={BLUE}
          strokeWidth="4"
        />
        <path
          d="M708 206 Q728 255 728 330 Q728 400 708 455"
          stroke={BLUE}
          strokeWidth="4"
        />

        {/* upper teeth - tilted along the curve */}
        <g stroke={WHITE} strokeWidth="3">
          <g transform="rotate(-18 320 305)">
            <rect x="292" y="258" width="56" height="92" rx="24" />
          </g>
          <g transform="rotate(-12 378 302)">
            <rect x="347" y="248" width="62" height="104" rx="26" />
          </g>
          <g transform="rotate(-6 441 300)">
            <rect x="407" y="241" width="68" height="112" rx="28" />
          </g>
          <g transform="rotate(1 507 298)">
            <rect x="474" y="239" width="66" height="110" rx="28" />
          </g>
          <g transform="rotate(7 569 296)">
            <rect x="539" y="242" width="58" height="104" rx="25" />
          </g>
          <g transform="rotate(13 624 294)">
            <rect x="598" y="247" width="48" height="96" rx="22" />
          </g>
          <g transform="rotate(18 667 292)">
            <rect x="648" y="252" width="30" height="88" rx="14" />
          </g>
        </g>

        {/* lower teeth - tilted along the lower curve */}
        <g stroke={WHITE} strokeWidth="3">
          <g transform="rotate(16 326 392)">
            <rect x="300" y="349" width="52" height="86" rx="22" />
          </g>
          <g transform="rotate(10 383 391)">
            <rect x="353" y="344" width="60" height="94" rx="24" />
          </g>
          <g transform="rotate(4 444 390)">
            <rect x="411" y="340" width="66" height="100" rx="27" />
          </g>
          <g transform="rotate(-2 507 388)">
            <rect x="477" y="338" width="60" height="98" rx="26" />
          </g>
          <g transform="rotate(-8 565 386)">
            <rect x="538" y="336" width="52" height="94" rx="23" />
          </g>
          <g transform="rotate(-13 615 382)">
            <rect x="592" y="332" width="42" height="86" rx="20" />
          </g>
          <g transform="rotate(-18 653 377)">
            <rect x="639" y="329" width="26" height="78" rx="12" />
          </g>
        </g>
      </g>
    </GuideShell>
  );
}

function RightGuide() {
  return (
    <GuideShell>
      <g
        transform="translate(1000,0) scale(-1,1)"
        fill="none"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <circle cx="500" cy="330" r="220" stroke={WHITE} strokeWidth="4.5" />

        {/* blue side guide */}
        <path
          d="M220 245 Q410 190 700 205 Q785 210 860 228"
          stroke={BLUE}
          strokeWidth="4"
        />
        <path
          d="M245 430 Q455 482 705 455 Q795 445 865 390"
          stroke={BLUE}
          strokeWidth="4"
        />
        <path
          d="M708 206 Q728 255 728 330 Q728 400 708 455"
          stroke={BLUE}
          strokeWidth="4"
        />

        {/* upper teeth - tilted along the curve */}
        <g stroke={WHITE} strokeWidth="3">
          <g transform="rotate(-18 320 305)">
            <rect x="292" y="258" width="56" height="92" rx="24" />
          </g>
          <g transform="rotate(-12 378 302)">
            <rect x="347" y="248" width="62" height="104" rx="26" />
          </g>
          <g transform="rotate(-6 441 300)">
            <rect x="407" y="241" width="68" height="112" rx="28" />
          </g>
          <g transform="rotate(1 507 298)">
            <rect x="474" y="239" width="66" height="110" rx="28" />
          </g>
          <g transform="rotate(7 569 296)">
            <rect x="539" y="242" width="58" height="104" rx="25" />
          </g>
          <g transform="rotate(13 624 294)">
            <rect x="598" y="247" width="48" height="96" rx="22" />
          </g>
          <g transform="rotate(18 667 292)">
            <rect x="648" y="252" width="30" height="88" rx="14" />
          </g>
        </g>

        {/* lower teeth - tilted along the lower curve */}
        <g stroke={WHITE} strokeWidth="3">
          <g transform="rotate(16 326 392)">
            <rect x="300" y="349" width="52" height="86" rx="22" />
          </g>
          <g transform="rotate(10 383 391)">
            <rect x="353" y="344" width="60" height="94" rx="24" />
          </g>
          <g transform="rotate(4 444 390)">
            <rect x="411" y="340" width="66" height="100" rx="27" />
          </g>
          <g transform="rotate(-2 507 388)">
            <rect x="477" y="338" width="60" height="98" rx="26" />
          </g>
          <g transform="rotate(-8 565 386)">
            <rect x="538" y="336" width="52" height="94" rx="23" />
          </g>
          <g transform="rotate(-13 615 382)">
            <rect x="592" y="332" width="42" height="86" rx="20" />
          </g>
          <g transform="rotate(-18 653 377)">
            <rect x="639" y="329" width="26" height="78" rx="12" />
          </g>
        </g>
      </g>
    </GuideShell>
  );
}

function LowerGuide() {
  return (
    <GuideShell>
      <g fill="none" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="500" cy="330" r="220" stroke={WHITE} strokeWidth="4.5" />

        {/* blue curved lower guide */}
        <path
          d="M265 292 Q290 470 500 515 Q710 470 735 292"
          stroke={BLUE}
          strokeWidth="4"
        />

        {/* white teeth following the curve */}
        <g stroke={WHITE} strokeWidth="3">
          {/* left side */}
          <ellipse cx="305" cy="220" rx="32" ry="40" />
          <ellipse cx="304" cy="290" rx="34" ry="44" />
          <ellipse cx="314" cy="365" rx="36" ry="48" />
          <ellipse cx="342" cy="438" rx="34" ry="46" />

          {/* front curved section */}
          <ellipse cx="408" cy="472" rx="22" ry="34" />
          <ellipse cx="455" cy="490" rx="20" ry="32" />
          <ellipse cx="500" cy="498" rx="18" ry="30" />
          <ellipse cx="545" cy="490" rx="20" ry="32" />
          <ellipse cx="592" cy="472" rx="22" ry="34" />

          {/* right side */}
          <ellipse cx="658" cy="438" rx="34" ry="46" />
          <ellipse cx="686" cy="365" rx="36" ry="48" />
          <ellipse cx="696" cy="290" rx="34" ry="44" />
          <ellipse cx="695" cy="220" rx="32" ry="40" />
        </g>
      </g>
    </GuideShell>
  );
}

function UpperGuide() {
  return (
    <GuideShell>
      <g fill="none" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="500" cy="330" r="220" stroke={WHITE} strokeWidth="4.5" />

        <path
          d="M215 352 Q245 165 500 152 Q755 165 785 352"
          stroke={BLUE}
          strokeWidth="4"
        />

        <g stroke={WHITE} strokeWidth="3.1">
          <path d="M300 445 Q274 437 266 404 Q265 372 286 349 Q309 330 336 335 Q357 340 366 361 Q371 387 357 410 Q340 436 300 445 Z" />
          <path d="M318 395 Q293 387 286 356 Q287 326 309 304 Q331 288 356 291 Q376 294 387 313 Q393 337 381 359 Q365 384 318 395 Z" />
          <path d="M348 347 Q322 341 314 309 Q315 279 339 258 Q361 242 385 243 Q404 245 415 264 Q422 288 410 311 Q393 336 348 347 Z" />
          <path d="M391 308 Q365 302 359 271 Q362 241 387 224 Q410 210 435 211 Q455 213 466 231 Q473 256 461 279 Q442 302 391 308 Z" />
          <path d="M447 283 Q422 280 414 248 Q418 217 444 202 Q468 191 494 193 Q513 196 523 213 Q529 236 517 258 Q499 278 447 283 Z" />

          <path d="M553 283 Q578 280 586 248 Q582 217 556 202 Q532 191 506 193 Q487 196 477 213 Q471 236 483 258 Q501 278 553 283 Z" />
          <path d="M609 308 Q635 302 641 271 Q638 241 613 224 Q590 210 565 211 Q545 213 534 231 Q527 256 539 279 Q558 302 609 308 Z" />
          <path d="M652 347 Q678 341 686 309 Q685 279 661 258 Q639 242 615 243 Q596 245 585 264 Q578 288 590 311 Q607 336 652 347 Z" />
          <path d="M682 395 Q707 387 714 356 Q713 326 691 304 Q669 288 644 291 Q624 294 613 313 Q607 337 619 359 Q635 384 682 395 Z" />
          <path d="M700 445 Q726 437 734 404 Q735 372 714 349 Q691 330 664 335 Q643 340 634 361 Q629 387 643 410 Q660 436 700 445 Z" />
        </g>
      </g>
    </GuideShell>
  );
}
