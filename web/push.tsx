import { Bell, BellOff } from "lucide-react";
import { useEffect, useState } from "react";
import { api, errorMessage, type Session } from "./api.js";

export function WicketAlerts({ session, signIn }: { session: Session | null; signIn: () => void }) {
  const [publicKey, setPublicKey] = useState<string | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) return;
    const controller = new AbortController();
    void api<{ publicKey: string | null }>("/push/key", { signal: controller.signal }).then(async result => {
      if (!result.publicKey || controller.signal.aborted) return;
      const registration = await navigator.serviceWorker.ready;
      const active = await registration.pushManager.getSubscription();
      if (controller.signal.aborted) return;
      setEnabled(Boolean(active));
      setPublicKey(result.publicKey);
    }).catch(() => undefined);
    return () => controller.abort();
  }, []);

  async function toggle() {
    if (!session) return signIn();
    if (!publicKey) return;
    setBusy(true);
    setError("");
    try {
      if (!enabled && await Notification.requestPermission() !== "granted") {
        throw new Error("Allow notifications in your browser to receive wicket alerts");
      }
      const registration = await navigator.serviceWorker.ready;
      let subscription = await registration.pushManager.getSubscription();
      if (subscription && enabled) {
        await api("/push/unsubscribe", { token: session.token, body: { endpoint: subscription.endpoint } });
        await subscription.unsubscribe();
        setEnabled(false);
      } else {
        subscription ??= await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: publicKey });
        try {
          await api("/push/subscribe", { token: session.token, body: subscription.toJSON() });
        } catch (reason) {
          await subscription.unsubscribe();
          throw reason;
        }
        setEnabled(true);
      }
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusy(false);
    }
  }

  if (!publicKey) return null;
  const Icon = enabled ? BellOff : Bell;
  return <div className="wicket-alerts">
    <button className="button" onClick={() => void toggle()} disabled={busy}><Icon size={16} /> {enabled ? "Turn off wicket alerts" : "Wicket alerts"}</button>
    {error && <p className="error" role="alert">{error}</p>}
  </div>;
}
