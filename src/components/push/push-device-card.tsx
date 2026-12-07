"use client";

import { useCallback, useEffect, useState } from "react";
import { Section } from "@/components/settings/ui";

interface DeviceInfo {
  service: string;
  lastSentAt: string | null;
}
interface TestResult {
  service: string;
  ok: boolean;
  status?: number;
  message?: string;
}

type State = "loading" | "unsupported" | "install-first" | "not-configured" | "blocked" | "off" | "on";

const urlBase64ToUint8Array = (base64: string) => {
  const padded = (base64 + "=".repeat((4 - (base64.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(padded);
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
};

const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const isInstalled = () => window.matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;

const MESSAGES: Record<State, string> = {
  loading: "Checking this device…",
  unsupported: "This browser can't receive phone notifications. Try Chrome on Android, or Safari on iPhone with the app added to the Home Screen.",
  "install-first": "On iPhone, first tap Share → Add to Home Screen, then open RetailsPro from the new icon and come back here.",
  "not-configured": "Push isn't set up on the server yet. The owner needs to add the VAPID keys on Vercel (see the setup note).",
  blocked: "Notifications are blocked for this site. Allow them in the browser / phone settings for RetailsPro, then reload this page.",
  off: "Notifications are off on this device.",
  on: "Notifications are on for this device.",
};

/** Settings → Notifications: switch phone notifications on or off for the device you're using right now. */
export function PushDeviceCard() {
  const [state, setState] = useState<State>("loading");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [devices, setDevices] = useState<DeviceInfo[]>([]);
  const [lines, setLines] = useState<string[]>([]);

  const refresh = useCallback(async () => {
    if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
      setState(isIos() && !isInstalled() ? "install-first" : "unsupported");
      return;
    }
    if (isIos() && !isInstalled()) return setState("install-first");
    try {
      const res = await fetch("/api/push/subscribe", { cache: "no-store" });
      const info = (await res.json()) as { configured?: boolean; deviceList?: DeviceInfo[] };
      setDevices(info.deviceList ?? []);
      if (!info.configured) return setState("not-configured");
      if (Notification.permission === "denied") return setState("blocked");
      const reg = await navigator.serviceWorker.getRegistration("/sw.js");
      const sub = await reg?.pushManager.getSubscription();
      setState(sub && Notification.permission === "granted" ? "on" : "off");
    } catch {
      setState("off");
    }
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => void refresh(), 0); // browser APIs are only readable after mount
    return () => clearTimeout(timer);
  }, [refresh]);

  async function turnOn() {
    setBusy(true);
    setNote("");
    try {
      const permission = await Notification.requestPermission(); // must happen straight from the tap
      if (permission !== "granted") {
        setState(permission === "denied" ? "blocked" : "off");
        return;
      }
      const info = (await (await fetch("/api/push/subscribe", { cache: "no-store" })).json()) as { configured?: boolean; publicKey?: string };
      if (!info.configured || !info.publicKey) return setState("not-configured");
      const reg = await navigator.serviceWorker.register("/sw.js");
      await navigator.serviceWorker.ready;
      const existing = await reg.pushManager.getSubscription();
      const sub = existing ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(info.publicKey) }));
      const res = await fetch("/api/push/subscribe", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ subscription: sub.toJSON() }) });
      if (!res.ok) throw new Error(((await res.json().catch(() => null)) as { error?: { message?: string } } | null)?.error?.message ?? "Couldn't save this device.");
      setState("on");
      setNote("Done. Use “Send test” to check it.");
      await refresh();
    } catch (err) {
      // The error name tells what failed, e.g. Firefox's "AbortError: Registration failed - push service error".
      setNote(err instanceof Error ? `${err.name}: ${err.message}` : "Something went wrong.");
      await refresh();
    } finally {
      setBusy(false);
    }
  }

  async function turnOff() {
    setBusy(true);
    setNote("");
    try {
      const reg = await navigator.serviceWorker.getRegistration("/sw.js");
      const sub = await reg?.pushManager.getSubscription();
      if (sub) {
        await fetch("/api/push/subscribe", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ endpoint: sub.endpoint }) });
        await sub.unsubscribe();
      }
      setState("off");
    } finally {
      setBusy(false);
    }
  }

  async function sendTest() {
    setBusy(true);
    setNote("");
    setLines([]);
    try {
      const res = await fetch("/api/push/test", { method: "POST" });
      const data = (await res.json().catch(() => null)) as { sent?: number; results?: TestResult[]; error?: { message?: string } } | null;
      if (!res.ok) setNote(data?.error?.message ?? "Test failed.");
      else if (!data?.results?.length) setNote("No device is registered for your account yet.");
      else {
        setNote(data.sent ? "The push service accepted the message. It should show on the device in a few seconds." : "No push service accepted the message.");
        setLines(data.results.map((r) => `${r.service}: ${r.ok ? "accepted" : `failed${r.status ? ` (HTTP ${r.status})` : ""}${r.message ? ` — ${r.message}` : ""}`}`));
      }
      await refresh();
    } finally {
      setBusy(false);
    }
  }

  const btn = "focus-ring rounded-xl border px-3.5 py-2 text-[13px] font-semibold disabled:opacity-50";
  return (
    <Section title="This device" description="Phone notifications for new orders, courier updates and low stock. Each person switches on their own phone here; Settings below decide which roles receive which alerts.">
      <div className="flex flex-wrap items-center gap-3">
        <p className="text-[13px]" style={{ color: "var(--text-muted)" }}>
          {MESSAGES[state]}
        </p>
        {state === "off" && (
          <button type="button" className={btn} style={{ background: "var(--brand)", color: "#fff", borderColor: "var(--brand)" }} disabled={busy} onClick={() => void turnOn()}>
            Turn on notifications
          </button>
        )}
        {state === "on" && (
          <>
            <button type="button" className={btn} style={{ borderColor: "var(--border)", color: "var(--text)" }} disabled={busy} onClick={() => void sendTest()}>
              Send test
            </button>
            <button type="button" className={btn} style={{ borderColor: "var(--border)", color: "var(--text)" }} disabled={busy} onClick={() => void turnOff()}>
              Turn off
            </button>
          </>
        )}
      </div>
      {note && (
        <p className="mt-2 text-[12.5px]" style={{ color: "var(--text-muted)" }}>
          {note}
        </p>
      )}
      {lines.map((l) => (
        <p key={l} className="mt-1 text-[12.5px]" style={{ color: "var(--text-muted)" }}>
          {l}
        </p>
      ))}
      {devices.length > 0 && (
        <p className="mt-2 text-[12.5px]" style={{ color: "var(--text-muted)" }}>
          Devices on your account: {devices.map((d) => `${d.service}${d.lastSentAt ? "" : " (nothing sent yet)"}`).join(", ")}.
        </p>
      )}
      {state !== "on" && state !== "loading" && (
        <p className="mt-2 text-[12px]" style={{ color: "var(--text-muted)" }}>
          If it won&apos;t turn on in Firefox: use a normal window (not Private), allow notifications for this site, and on Windows turn off Focus assist / Do not disturb. On Android, also allow notifications for Firefox in the phone&apos;s app settings.
        </p>
      )}
    </Section>
  );
}
