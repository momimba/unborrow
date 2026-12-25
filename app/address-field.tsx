"use client";

type Props = {
  id: string;
  label: string;
  value: string;
  disabled: boolean;
  invalid: boolean;
  describedBy?: string;
  change: (value: string) => void;
  paste: () => void;
};

export async function readClipboardText() {
  try { return (await navigator.clipboard.readText()).trim(); }
  catch { return ""; } // Unavailable API or denied access. Native paste still works.
}

// Keep native wrapping, selection and copy. A single-line input would hide
// part of a 56-character address, even on many desktop layouts.
export function AddressField({ id, label, value, disabled, invalid, describedBy, change, paste }: Props) {
  return <div className="address-field">
    <div className="spread">
      <label htmlFor={id}>{label}</label>
      <button type="button" className="text-button" disabled={disabled} onClick={paste}>Paste</button>
    </div>
    <textarea id={id} placeholder="G…" autoComplete="off" autoCapitalize="none" spellCheck={false}
      rows={2} value={value} disabled={disabled} aria-invalid={invalid} aria-describedby={describedBy}
      onChange={event => change(event.target.value.trim())} />
  </div>;
}
