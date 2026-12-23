// The header's ツール・出力: for this chat only, before it starts or along the way, which tools the model is offered
// (all at once, by group, or one by one, each with about what it costs to send), how long an answer may be, how much
// the model thinks, and whether its earlier reasoning goes back to it. Saved with the chat (state/chat-options.ts).
import { useId, useRef, useState } from 'preact/hooks';
import { currentConv, currentPath } from '../../state/screen/open';
import { chatOptionsOf, DEFAULT_CHAT_OPTIONS, earlierReasoningOf, EFFORT_NAMES, sendsReasoningBack, setChatOptions, thinkingSteps, toolOn, toolsHeldBack, toolsOff, type ChatOptions } from '../../state/chat-options';
import { modelOf, providerById } from '../../state/models';
import { toolGroups, type ToolGroup } from '../../state/tool-registry';
import { formatNumber } from '../../lib/i18n';
import { isOneOf } from '../../lib/parse';
import { Popover } from '../menu';
import { Switch } from '../settings/settings-ui';
import { Button, Chevron, HelpTip, Icon, Select, cx } from '../ui';
import { t } from './messages';

const MAX_TOKENS = [1000, 2000, 4000, 8000, 16000, 32000, 64000, 128000];
const effortLabel = (e: string) => (isOneOf(EFFORT_NAMES, e) ? t(`opts.effort.${e}`) : e);

const changed = (o: ChatOptions) => o.off.size > 0 || o.tools || o.maxTokens !== null || o.reasoningEffort !== null || o.resendReasoning !== null;
const tokens = (n: number) => t('opts.tokens', { n: formatNumber(n) });

/** Everything in a group, or one tool, turned on or off (a group's own switch clears what was set one by one) */
function setTools(o: ChatOptions, groups: ToolGroup[], ids: string[], on: boolean): ReadonlySet<string> {
  const off = new Set(o.off);
  for (const id of ids) {
    const group = groups.find((g) => g.id === id);
    if (group) for (const tool of group.tools) off.delete(tool.name);
    if (on) off.delete(id);
    else off.add(id);
  }
  return off;
}

export function ChatOptionsButton() {
  const ref = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const conv = currentConv.value;
  const o = chatOptionsOf(conv);
  return (
    <>
      <Button ref={ref} aria-label={t('opts.button')} aria-expanded={open} onClick={() => setOpen(!open)} class={cx('text-xs', changed(o) && 'text-ink-strong')}>
        <Icon name="wrench" class="size-4" />
        <span class="hidden sm:inline">{t('opts.button')}</span>
        {changed(o) && <span class="size-1.5 rounded-full bg-accent" aria-hidden="true" />}
      </Button>
      {open && (
        <Popover anchor={ref.current} onClose={() => setOpen(false)} placement="bottom-end" role="dialog" label={t('opts.label')} class="w-80 p-3">
          <ChatOptionsPanel />
        </Popover>
      )}
    </>
  );
}

function ChatOptionsPanel() {
  const conv = currentConv.value;
  const chosen = chatOptionsOf(conv);
  const model = modelOf(conv.providerId, conv.modelId);
  const groups = toolGroups({ conv, messageId: '', model, history: currentPath.value });
  // Tools off by default show as turned off, and turning any on here offers it to this chat all the same
  const heldBack = toolsHeldBack(model);
  const held = !!toolsOff(conv, model);
  const o = held ? { ...chosen, off: new Set(groups.map((g) => g.id)) } : chosen;
  const [shown, setShown] = useState<ReadonlySet<string>>(new Set());
  const resendId = useId();
  const set = (patch: Partial<ChatOptions>) => void setChatOptions(patch, conv.id);
  const setOff = (off: ReadonlySet<string>) => set({ off, ...(held ? { tools: true } : {}) });
  const allTools = groups.flatMap((g) => g.tools.map((x) => ({ group: g.id, ...x })));
  const onTools = allTools.filter((x) => toolOn(o, x.group, x.name));
  const groupOn = (g: ToolGroup) => g.tools.some((x) => toolOn(o, g.id, x.name));
  const sum = (list: { tokens: number }[]) => list.reduce((n, x) => n + x.tokens, 0);
  const thinking = thinkingSteps(model?.capabilities);
  // Some providers never take earlier reasoning back, and some always need it: there is nothing to choose
  const cfg = providerById(conv.providerId);
  const need = cfg ? earlierReasoningOf(cfg.id, conv.modelId) : 'never';
  const resends = !!model?.capabilities.reasoning && need !== 'never' && need !== 'required';
  const maxes = MAX_TOKENS.filter((n) => !model?.maxOutputTokens || n <= model.maxOutputTokens);
  return (
    <div class="space-y-4 text-sm">
      <div data-tip-around class="flex items-center gap-1">
        <h2 class="font-semibold text-ink-strong">{t('opts.label')}</h2>
        <HelpTip label={t('opts.label')} text={t('opts.note')} />
      </div>

      <section class="space-y-1">
        <div class="flex items-center gap-2">
          <h3 class="flex-1 font-medium">{t('opts.tools')}</h3>
          {groups.length > 0 && <span class="text-xs text-muted tabular-nums">{tokens(sum(onTools))}</span>}
          {groups.length > 0 && <Switch label={t('opts.all')} checked={onTools.length > 0} onChange={(on) => setOff(setTools(o, groups, groups.map((g) => g.id), on))} />}
        </div>
        {groups.length === 0 && <p class="text-xs text-muted">{t('opts.noTools')}</p>}
        {heldBack && model && (
          <div data-tip-around class="flex items-start gap-1 text-xs text-muted">
            <p class="flex-1">{heldBack === 'refused' ? t('opts.toolsRefused') : t('opts.toolsShort', { n: formatNumber(model.contextLength ?? 0) })}</p>
            <HelpTip label={t('opts.toolsWhy')} text={heldBack === 'refused' ? t(model.local?.server === 'vllm' ? 'opts.allowTools.vllm' : 'opts.allowTools') : `${t('opts.raise')}\n\n${t(`opts.raise.${model.local?.server ?? 'other'}`)}`} />
          </div>
        )}
        <ul class="space-y-0.5">
          {groups.map((g) => {
            const open = shown.has(g.id);
            return (
              <li key={g.id}>
                <div class="flex items-center gap-2">
                  <button
                    type="button"
                    class="-mx-1 flex min-w-0 flex-1 items-center gap-1.5 rounded-md px-1 py-1 text-left hover:bg-glass-strong"
                    aria-expanded={open}
                    onClick={() => setShown(open ? new Set([...shown].filter((x) => x !== g.id)) : new Set([...shown, g.id]))}
                  >
                    <span class="min-w-0 flex-1 truncate">{g.label}</span>
                    <span class="shrink-0 text-xs text-muted tabular-nums">{tokens(sum(g.tools.filter((x) => toolOn(o, g.id, x.name))))}</span>
                    <Chevron open={open} />
                  </button>
                  <Switch label={g.label} checked={groupOn(g)} onChange={(on) => setOff(setTools(o, groups, [g.id], on))} />
                </div>
                {open && (
                  <ul class="mt-0.5 mb-1 space-y-0.5 border-l border-line pl-3">
                    {g.tools.map((x) => (
                      <li key={x.name} class="flex items-center gap-2 py-0.5 text-xs">
                        <span class="min-w-0 flex-1 truncate">{x.label}</span>
                        {x.tokens > 0 && <span class="shrink-0 text-muted tabular-nums">{tokens(x.tokens)}</span>}
                        <Switch
                          label={x.label}
                          checked={toolOn(o, g.id, x.name)}
                          onChange={(on) => {
                            const off = new Set(o.off);
                            // Turning one on inside a group that was off: the group is on again, with only this one
                            if (on && off.has(g.id)) {
                              off.delete(g.id);
                              for (const y of g.tools) if (y.name !== x.name) off.add(y.name);
                            }
                            if (on) off.delete(x.name);
                            else off.add(x.name);
                            setOff(off);
                          }}
                        />
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      </section>

      <label class="flex items-center justify-between gap-3">
        {t('opts.maxTokens')}
        <Select compact value={String(o.maxTokens ?? '')} onChange={(e) => set({ maxTokens: Number(e.currentTarget.value) || null })}>
          <option value="">{t('opts.maxDefault')}</option>
          {maxes.map((n) => (
            <option key={n} value={n}>
              {t('opts.maxN', { n: formatNumber(n) })}
            </option>
          ))}
        </Select>
      </label>

      {/* One step per level, off first where the model can be told not to think; the model's own default, when its
          provider says which, is that level marked as such, and chosen sends nothing */}
      {thinking.levels.length > 0 && (
        <label class="flex items-center justify-between gap-3">
          {t('opts.effort')}
          <Select compact value={o.reasoningEffort === thinking.default ? '' : (o.reasoningEffort ?? '')} onChange={(e) => set({ reasoningEffort: e.currentTarget.value || null })}>
            {!thinking.default && <option value="">{t('opts.effortDefault')}</option>}
            {thinking.levels.map((x) => (
              <option key={x} value={x === thinking.default ? '' : x}>
                {x === thinking.default ? t('opts.effortIsDefault', { level: effortLabel(x) }) : effortLabel(x)}
              </option>
            ))}
          </Select>
        </label>
      )}

      {resends && (
        <div data-tip-around class="flex items-center justify-between gap-4">
          <span class="flex items-center gap-1">
            <label for={resendId} class="cursor-pointer">
              {t('opts.resend')}
            </label>
            <HelpTip label={t('opts.resend')} text={t('opts.resendDesc')} />
          </span>
          <Switch id={resendId} checked={sendsReasoningBack(conv, conv.providerId, conv.modelId)} onChange={(v) => set({ resendReasoning: v })} />
        </div>
      )}

      {changed(chosen) && (
        <Button variant="outline" class="w-full text-xs" onClick={() => set(DEFAULT_CHAT_OPTIONS)}>
          {t('opts.reset')}
        </Button>
      )}
    </div>
  );
}
