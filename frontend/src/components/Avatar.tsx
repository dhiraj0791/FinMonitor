import { useEffect, useState } from "react";
import { useAuth } from "../hooks/useAuth";
import { download } from "../services/api";

/** The user's profile photo, or their first initial when there is none. */
export function Avatar({ size = "h-7 w-7", text = "text-xs" }: { size?: string; text?: string }) {
  const { user, version } = useAuth();
  const [url, setUrl] = useState<string | null>(null);
  const hasPhoto = user?.has_avatar ?? false;

  useEffect(() => {
    if (!hasPhoto) { setUrl(null); return; }
    let objectUrl: string | null = null;
    let cancelled = false;
    download("/api/auth/avatar").then((blob) => {
      if (cancelled) return;
      objectUrl = URL.createObjectURL(blob);
      setUrl(objectUrl);
    }).catch(() => setUrl(null));   // no photo shown: the initial is used instead
    return () => { cancelled = true; if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [hasPhoto, version]);

  if (url) return <img src={url} alt="" className={`${size} shrink-0 rounded-full object-cover`} />;
  return (
    <span className={`flex ${size} shrink-0 items-center justify-center rounded-full bg-white ${text} font-semibold text-slate-950`}>
      {(user?.name ?? "?").charAt(0).toUpperCase()}
    </span>
  );
}
