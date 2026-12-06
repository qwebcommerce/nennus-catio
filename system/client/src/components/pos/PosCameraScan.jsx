import React, { useEffect, useRef, useState } from "react";
import UxDialog from "../UxDialog.jsx";

const FORMATS = ["ean_13", "ean_8", "upc_a", "upc_e", "code_128", "code_39", "code_93", "codabar", "itf", "qr_code"];

/**
 * fix-pui: scan a barcode with the device camera (BarcodeDetector + getUserMedia) in an in-app dialog.
 * Where the browser has no BarcodeDetector or no camera (or the camera is refused), a plain message
 * says so and the USB scanner / typing still work. A code found goes through the same lookup as a
 * USB scan (onCode), then the dialog closes and the camera is switched off.
 */
export default function PosCameraScan({ open, onClose, onCode, t }) {
  const videoRef = useRef(null);
  const [state, setState] = useState("idle"); // idle | starting | scanning | unsupported | nocamera | denied
  const onCodeRef = useRef(onCode);
  onCodeRef.current = onCode;

  useEffect(() => {
    if (!open) return undefined;
    let stream = null;
    let timer = null;
    let stopped = false;
    const stop = () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      stream?.getTracks?.().forEach((tr) => tr.stop());
    };
    const Detector = typeof window !== "undefined" ? window.BarcodeDetector : undefined;
    if (!Detector) {
      setState("unsupported");
      return stop;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      setState("nocamera");
      return stop;
    }
    setState("starting");
    (async () => {
      let detector;
      try {
        const supported = (await Detector.getSupportedFormats?.()) || FORMATS;
        detector = new Detector({ formats: FORMATS.filter((f) => supported.includes(f)) });
      } catch {
        if (!stopped) setState("unsupported");
        return;
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: false });
      } catch (e) {
        if (!stopped) setState(e?.name === "NotAllowedError" || e?.name === "SecurityError" ? "denied" : "nocamera");
        return;
      }
      if (stopped) {
        stream.getTracks().forEach((tr) => tr.stop());
        return;
      }
      const video = videoRef.current;
      if (video) {
        video.srcObject = stream;
        await video.play().catch(() => {});
      }
      setState("scanning");
      const tick = async () => {
        if (stopped) return;
        try {
          const found = video && video.readyState >= 2 ? await detector.detect(video) : [];
          const code = found?.[0]?.rawValue;
          if (code && !stopped) {
            stop();
            onCodeRef.current?.(code);
            return;
          }
        } catch {
          /* a frame that could not be read */
        }
        timer = setTimeout(tick, 250);
      };
      tick();
    })();
    return stop;
  }, [open]);

  const message =
    state === "unsupported"
      ? t("pui.camera.unsupported")
      : state === "nocamera"
        ? t("pui.camera.noCamera")
        : state === "denied"
          ? t("pui.camera.denied")
          : state === "starting"
            ? t("pui.camera.starting")
            : t("pui.camera.hint");

  return (
    <UxDialog open={open} title={t("pui.camera.title")} cancelLabel={t("common.close")} onCancel={onClose} testId="pos-camera">
      {state === "scanning" || state === "starting" ? <video ref={videoRef} className="pui-camera__video" muted playsInline /> : null}
      <p className={state === "scanning" || state === "starting" ? "ux-note" : "ux-warn"} data-testid="pos-camera-msg" role="status">
        {message}
      </p>
    </UxDialog>
  );
}
