import { useEffect, useRef, useState } from 'react';
import { ScanBarcode } from 'lucide-react';
import { useI18n } from '../i18n';
import { Input } from './ui';

/** The same code again within this time is one label read twice, not a second piece. */
const REPEAT_MS = 1000;
/** A scanner types a whole code within a few milliseconds per key; a person is much slower. */
const SCANNER_KEY_GAP_MS = 60;

/**
 * Field for a USB / Bluetooth scanner, which types the code and presses Enter. It is cleared and focused
 * again straight away; codes are handled one after another, so fast scanning loses none. With
 * `anywhere`, a scan is also caught when the cursor is not in this field (but not while someone is
 * typing in another field), so a click somewhere else on the page loses no scan.
 */
export function ScanInput({
  onScan,
  onRepeat,
  label,
  hint,
  autoFocus = false,
  anywhere = false,
}: {
  onScan: (code: string) => Promise<void>;
  /** The scan was ignored as an accidental double read. */
  onRepeat?: (code: string) => void;
  label: string;
  hint?: string;
  autoFocus?: boolean;
  anywhere?: boolean;
}) {
  const { t } = useI18n();
  const [value, setValue] = useState('');
  const ref = useRef<HTMLInputElement>(null);
  const last = useRef({ code: '', at: 0 });
  const queue = useRef<Promise<void>>(Promise.resolve());
  // Always the latest handler, also for codes that waited in the queue.
  const handler = useRef(onScan);
  useEffect(() => {
    handler.current = onScan;
  });
  useEffect(() => {
    if (autoFocus) ref.current?.focus();
  }, [autoFocus]);

  function submit(scanned?: string) {
    // Read from the field itself: a scanner types faster than the screen updates.
    const code = (scanned ?? ref.current?.value ?? value).trim().toUpperCase();
    setValue('');
    ref.current?.focus();
    if (!code) return;
    const now = Date.now();
    const repeated = code === last.current.code && now - last.current.at < REPEAT_MS;
    last.current = { code, at: now };
    if (repeated) {
      onRepeat?.(code);
      return;
    }
    queue.current = queue.current.then(() => handler.current(code)).catch(() => undefined);
  }
  const submitRef = useRef(submit);
  useEffect(() => {
    submitRef.current = submit;
  });

  // Scans typed while the cursor is elsewhere on the page (not in another field).
  useEffect(() => {
    if (!anywhere) return;
    let buffer = '';
    let lastKeyAt = 0;
    function onKey(e: KeyboardEvent) {
      const target = e.target as HTMLElement | null;
      if (target === ref.current || target?.closest('input, textarea, select, [contenteditable="true"]')) return;
      if (e.ctrlKey || e.altKey || e.metaKey) return;
      const now = Date.now();
      if (now - lastKeyAt > SCANNER_KEY_GAP_MS) buffer = '';
      lastKeyAt = now;
      if (e.key === 'Enter') {
        if (buffer.length >= 4) {
          e.preventDefault();
          submitRef.current(buffer);
        }
        buffer = '';
      } else if (e.key.length === 1) {
        buffer += e.key;
      }
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [anywhere]);

  return (
    <Input
      ref={ref}
      label={label}
      hint={hint}
      prefix={<ScanBarcode className="h-5 w-5" />}
      placeholder={t('scan.placeholder')}
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onKeyDown={(e) => {
        if (e.key !== 'Enter') return;
        e.preventDefault();
        submit();
      }}
      maxLength={20}
      autoComplete="off"
      autoCapitalize="characters"
      spellCheck={false}
    />
  );
}
