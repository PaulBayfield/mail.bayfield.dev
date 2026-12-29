// A signature: written like a message, or as HTML (pasted from a generator, a company's template…).

import { useEffect, useRef, useState } from "react";
import { Code, ImageIcon, Switch, useToast } from "@paulbayfield/ui";
import { fromEditor, signatureContent, toEditor } from "../../lib/signature";
import { useSettings } from "../../lib/settings";
import { useRichText } from "../RichText";

/** A picture small enough to travel with every message. */
async function shrink(file: File): Promise<string> {
  const image = await createImageBitmap(file);
  const scale = Math.min(1, 480 / image.width, 240 / image.height);
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(image.width * scale));
  canvas.height = Math.max(1, Math.round(image.height * scale));
  canvas.getContext("2d")!.drawImage(image, 0, 0, canvas.width, canvas.height);
  const png = canvas.toDataURL("image/png");
  if (png.length < 80_000) return png;
  // A photo: JPEG has no transparency, so on white.
  const g = canvas.getContext("2d")!;
  g.globalCompositeOperation = "destination-over";
  g.fillStyle = "#fff";
  g.fillRect(0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", 0.85);
}

export function SignatureEditor({ signature, inReplies, onSave, onSaveAll }: { signature: string; inReplies: boolean; onSave: (patch: { signature?: string; signatureReplies?: boolean }) => Promise<void>; onSaveAll?: (signature: string) => Promise<void> }) {
  const { t } = useSettings();
  const toast = useToast();
  const editor = useRef<HTMLDivElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [html, setHtml] = useState(() => signatureContent(signature));
  const [saved, setSaved] = useState(html);
  const [source, setSource] = useState(false);
  const rich = useRichText(editor, () => setHtml(fromEditor(editor.current!)));

  useEffect(() => {
    if (!source && editor.current) editor.current.innerHTML = toEditor(html);
    // Only when switching: the editor owns its content while it's shown.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source]);

  const save = async (all = false) => {
    const clean = signatureContent(html);
    // Nothing visible left: no signature at all.
    const doc = new DOMParser().parseFromString(clean, "text/html").body;
    const value = doc.textContent?.trim() || doc.querySelector("img, hr") ? clean : "";
    if (value.length > 200_000) return toast(t("signatureTooLong"), "error");
    await (all ? onSaveAll!(value) : onSave({ signature: value }));
    setSaved(html);
  };

  return (
    <div className="signature-editor" onKeyDown={(e) => rich.keys(e)}>
      <div className="signature-tools">
        {!source && rich.buttons}
        {!source &&
          rich.button(t("addPicture"), <ImageIcon size={15} />, () => {
            rich.remember();
            picker.current?.click();
          })}
        <span className="toolbar-spacer" />
        <button type="button" className={`text-button small${source ? " active" : ""}`} aria-pressed={source} title={t("editHtml")} onClick={() => setSource(!source)}>
          <Code size={14} /> HTML
        </button>
      </div>
      {source ? (
        <textarea className="signature-source" value={html} spellCheck={false} aria-label="HTML" onChange={(e) => setHtml(e.target.value)} />
      ) : (
        <div
          ref={editor}
          className="editor signature-area"
          contentEditable
          role="textbox"
          aria-multiline
          aria-label={t("signature")}
          onInput={() => setHtml(fromEditor(editor.current!))}
          onPaste={(e) => {
            const pasted = e.clipboardData.getData("text/html");
            if (!pasted) return;
            e.preventDefault();
            rich.remember();
            // With its styles: a signature is often copied from another mail app.
            rich.insert(toEditor(pasted));
          }}
        />
      )}
      <input
        ref={picker}
        type="file"
        accept="image/png,image/jpeg,image/gif,image/webp"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) shrink(file).then((src) => rich.insert(`<img src="${src}" alt="">`), () => toast(t("pictureFailed"), "error"));
        }}
      />
      <div className="signature-foot">
        <label className="signature-replies">
          <Switch checked={inReplies} label={t("signatureReplies")} onChange={(signatureReplies) => void onSave({ signatureReplies })} />
          <span>{t("signatureReplies")}</span>
        </label>
        <span className="toolbar-spacer" />
        {onSaveAll && (
          <button type="button" className="text-button" onClick={() => void save(true)}>
            {t("signatureAll")}
          </button>
        )}
        <button type="button" className="primary-button" disabled={html === saved} onClick={() => void save()}>
          {t("save")}
        </button>
      </div>
      {rich.dialog}
    </div>
  );
}
