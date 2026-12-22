// What a file sets that the editor does not change, by name and value: rows among a panel's own, and its "Other" group
import { PropRow, Section } from '../../../../../components/ui/dense';
import { Button } from '../../../../../components/ui';
import { formatList, formatNumber } from '../../../../../lib/i18n';
import { easesOf, type Fact, type SceneState, type TrackTarget } from '../../../../../lib/scene/model';
import type { Editor } from '../../../core/editor';
import type { IconSpec } from '../../../core/editor';
import { EASE_NAMES, targetName } from '../../../labels';
import { t } from '../../../texts';
import { CommandIcon } from '../../../workspace/parts';

/** A value that is only shown, in a row as those that are changed */
export function ShownRow({ label, value }: { label: string; value: string }) {
  return (
    <PropRow label={label}>
      <span class="block text-xs break-words text-ink select-text">{value}</span>
    </PropRow>
  );
}

/** Names with their values, each name whole: a file's own names may be long */
export function FactList({ facts }: { facts: readonly Fact[] }) {
  return (
    <dl class="space-y-1.5 text-xs">
      {facts.map((f, i) => (
        <div key={i}>
          <dt class="break-all text-muted">{f.name}</dt>
          {f.value !== '' && <dd class="break-words text-ink select-text">{f.value}</dd>}
        </div>
      ))}
    </dl>
  );
}

/** What every file says: what a thing is called, a lens's limits, which tool wrote the file */
const USUAL = /(^|\.)name$|^camera\.perspective\.|^asset\./;

/** What the file sets that has no place of its own in the panel */
export function OtherSection({ facts }: { facts: readonly Fact[] }) {
  if (facts.length === 0) return null;
  return (
    <Section title={t('other')} defaultOpen={facts.some((f) => !USUAL.test(f.name))}>
      <FactList facts={facts} />
    </Section>
  );
}

/** What of a thing (`of`: whether a target is its own) the clips animate, and how each goes between its keys */
export function TrackRows({ state, of }: { state: SceneState; of: (target: TrackTarget) => boolean }) {
  const tracks = state.animation.clips.flatMap((clip) => clip.tracks.flatMap((track) => (of(track.target) ? [{ clip: clip.name, track }] : [])));
  if (tracks.length === 0) return null;
  return (
    <Section title={t('mode.animation')}>
      {tracks.map(({ clip, track }, i) => (
        <ShownRow key={i} label={targetName(track.target, state)} value={t('anim.track', { clip, easing: formatList(easesOf(track).map((e) => t(EASE_NAMES[e]))), n: formatNumber(track.keys.length) })} />
      ))}
    </Section>
  );
}

/** Objects by name, each with what it is; pressed, one is selected and its panel shown */
export function ObjectLinks({ editor, items }: { editor: Editor; items: readonly { id: string; name: string; detail: string; icon: IconSpec }[] }) {
  return (
    <>
      {items.map((x) => (
        <PropRow key={x.id} label={x.name}>
          <Button
            size="dense"
            variant="ghost"
            class="max-w-full"
            onClick={() => {
              editor.store.select(x.id);
              editor.panel.value = 'object';
            }}
          >
            <CommandIcon icon={x.icon} class="size-3.5 shrink-0" />
            <span class="truncate">{x.detail}</span>
          </Button>
        </PropRow>
      ))}
    </>
  );
}
