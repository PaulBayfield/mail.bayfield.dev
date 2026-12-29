// Someone's picture (server/src/faces.ts), over their initial until it's there, or when there's none.

import { useState } from "react";
import { Avatar } from "@paulbayfield/ui";
import { mediaUrl } from "../lib/api";
import { useApp } from "../lib/app";
import { useSettings } from "../lib/settings";

/** Asked once per visit: most people have no picture. */
const missing = new Set<string>();

export function Face({ name, address = "", size }: { name: string; address?: string; size: number }) {
  const { settings } = useSettings();
  const { hidden } = useApp();
  const [shown, setShown] = useState("");
  const [, setFailed] = useState("");
  const key = address.toLowerCase();
  // Not for spam: its senders' websites are better left alone.
  const ask = settings.faces && !hidden && key.includes("@") && !missing.has(key);
  return (
    <span className="face" style={{ width: size, height: size }}>
      <Avatar name={name || address} size={size} />
      {ask && (
        <img
          key={key}
          src={mediaUrl(`/face?a=${encodeURIComponent(key)}`)}
          alt=""
          loading="lazy"
          className={shown === key ? "shown" : ""}
          onLoad={() => setShown(key)}
          onError={() => {
            missing.add(key);
            setFailed(key);
          }}
        />
      )}
    </span>
  );
}
