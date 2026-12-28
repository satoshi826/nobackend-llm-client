// Settings → 表示 → フォント: the device's fonts the conversation's text and code are drawn in, listed by the browser
// where it can, else the fonts the systems come with that this device draws (lib/fonts.ts); UI chrome keeps the app's font
import { useState } from 'preact/hooks';
import { saveSettings, settings } from '../../state/settings';
import { BUILT_IN_FONTS, canvasMeasure, cssFamily, localFonts, matchFamilies, presentFonts, type FontKind } from '../../lib/fonts';
import { ChoiceField, ChoiceList, ChoiceOption, Collapse } from '../ui';
import { Group, Row } from './settings-ui';
import { t } from './messages';

const CODE_SAMPLE = '0O 1lI {} => !== ;';

const familyOf = (kind: FontKind) => (kind === 'body' ? settings.value.bodyFont : settings.value.codeFont);
const saveFamily = (kind: FontKind, family: string) => void saveSettings(kind === 'body' ? { bodyFont: family } : { codeFont: family });

/** A family as the conversation's text or code has it: first, then the app's own (styles.css --font-body, --font-mono) */
function look(kind: FontKind, family: string) {
  const app = kind === 'body' ? 'var(--font-app)' : 'var(--font-app-mono)';
  return { fontFamily: family ? `${cssFamily(family)}, ${app}` : app };
}

/** A family's name and a line of sample text, both drawn in it */
function Sample({ kind, family, name }: { kind: FontKind; family: string; name: string }) {
  return (
    <span class="block" style={look(kind, family)}>
      <span class="block [overflow-wrap:anywhere]">{name}</span>
      <span class="block text-xs leading-5 text-muted">{kind === 'body' ? t('font.sample') : CODE_SAMPLE}</span>
    </span>
  );
}

/**
 * The families to choose from, once found in this visit: the device's as the browser lists them (asked in the press
 * itself, the browser asking its permission the first time), else, per kind, the built-in ones this device draws,
 * measured after the press is drawn
 */
const found = new Map<string, Promise<string[]>>();
function familiesFor(kind: FontKind): Promise<string[]> {
  const query = localFonts();
  const key = query ? 'device' : kind;
  let list = found.get(key);
  if (!list) {
    list = query ? query() : new Promise((done) => requestAnimationFrame(() => setTimeout(() => done(presentFonts(BUILT_IN_FONTS[kind], canvasMeasure() ?? (() => ''))))));
    found.set(key, list);
    // Refused (the browser's permission): asked again at the next press
    void list.catch(() => found.delete(key));
  }
  return list;
}

function FontChoice({ kind, label }: { kind: FontKind; label: string }) {
  const family = familyOf(kind);
  const [open, setOpen] = useState(false);
  const [families, setFamilies] = useState<string[]>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [q, setQ] = useState('');
  const toggle = async () => {
    if (open || families) return setOpen(!open);
    const asked = familiesFor(kind);
    setBusy(true);
    setFailed(false);
    try {
      setFamilies(await asked);
      setOpen(true);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  const pick = (f: string) => {
    saveFamily(kind, f);
    setOpen(false);
    setQ('');
  };
  const all = families ?? [];
  const options = [
    ...(q.trim()
      ? []
      : [
          <ChoiceOption key="" selected={!family} onClick={() => pick('')}>
            <Sample kind={kind} family="" name={t('font.default')} />
          </ChoiceOption>,
          ...(families && !all.length ? [<li key="none" class="px-2 py-3 text-xs text-muted">{t('font.noOthers')}</li>] : [])
        ]),
    // Laid out only near the view: each family loads its font to be measured
    ...matchFamilies(all, q).map((f) => (
      <ChoiceOption key={f} selected={f === family} onClick={() => pick(f)} class="[contain-intrinsic-size:auto_3.25rem] [content-visibility:auto]">
        <Sample kind={kind} family={f} name={f} />
      </ChoiceOption>
    ))
  ];
  return (
    <Row
      label={label}
      below={
        <div class="text-sm">
          <ChoiceField label={label} open={open} busy={busy} onClick={() => void toggle()}>
            <Sample kind={kind} family={family} name={family || t('font.default')} />
          </ChoiceField>
          {failed && <p role="alert" class="mt-1.5 px-1 text-xs leading-5 text-danger">{t('font.denied')}</p>}
          <Collapse open={open}>
            <ChoiceList label={label} query={q} onQuery={setQ}>
              {options}
            </ChoiceList>
          </Collapse>
        </div>
      }
    />
  );
}

export function FontGroup() {
  return (
    <Group title={t('font.title')} help={t('font.help')}>
      <FontChoice kind="body" label={t('font.body')} />
      <FontChoice kind="code" label={t('font.code')} />
    </Group>
  );
}
