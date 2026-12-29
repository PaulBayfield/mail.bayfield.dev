// Small pieces shared by Mail's views.

import { useState, type ReactNode } from "react";
import { FileText, ImageIcon, useToast } from "@paulbayfield/ui";
import { isPicture } from "../lib/api";
import { isTauri, saveFile } from "../lib/desktop";
import { useSettings } from "../lib/settings";

/** The text of a bit of HTML, for previews. Parsed without loading or running anything. */
export const htmlText = (html: string) => new DOMParser().parseFromString(html.replace(/<(br|\/p|\/div|\/li)[^>]*>/gi, " $&"), "text/html").body.textContent?.replace(/\s+/g, " ").trim() ?? "";

/** An attachment: its picture or type, name and size. */
export function FileCard({ name, type, size, src, href, onRemove, action }: { name: string; type: string; size: number; src?: string; href?: string; onRemove?: ReactNode; action?: ReactNode }) {
  const { f } = useSettings();
  const toast = useToast();
  const [broken, setBroken] = useState(false);
  const ext = /\.([a-z0-9]{1,5})$/i.exec(name)?.[1].toUpperCase();
  const save = (e: React.MouseEvent) => {
    if (!isTauri) return;
    e.preventDefault();
    saveFile(href!, name).catch((err: Error) => toast(err.message, "error"));
  };
  const inside = (
    <>
      <span className="file-thumb">
        {src && !broken ? <img src={src} alt="" loading="lazy" onError={() => setBroken(true)} /> : isPicture(type) ? <ImageIcon size={16} /> : ext ? <b>{ext}</b> : <FileText size={16} />}
      </span>
      <span className="file-text">
        <span className="file-name">{name}</span>
        <span className="file-size">{f.bytes(size)}</span>
      </span>
    </>
  );
  return (
    <div className="file" title={name}>
      {href ? (
        <a className="file-main" href={href} download={name} onClick={save}>
          {inside}
        </a>
      ) : (
        <span className="file-main">{inside}</span>
      )}
      {onRemove}
      {action}
    </div>
  );
}
