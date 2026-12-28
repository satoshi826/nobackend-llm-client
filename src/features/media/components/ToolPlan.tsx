// The request a generate_image call will send, on its card before it runs
import type { ToolPart } from '../../../components/extensions';
import { currentConv, messages } from '../../../state/screen/open';
import { useEffect, useState } from 'preact/hooks';
import type { ImageReference } from '../records';
import { plannedInput, plannedModel, plannedPlace, plannedRequest } from '../image/planned';
import { toolReferenceIds } from '../image/tool-run';
import { referenceMax, referenceRole, type ImageModelInfo } from '../image/providers/common';
import { RequestDetails } from './ToolDetail';

/** The reference images a call will send, as the model named them (by path); undefined while they are looked up */
function usePlannedReferences(refs: string[] | undefined, m: ImageModelInfo | undefined): ImageReference[] | undefined {
  const [ids, setIds] = useState<string[]>();
  const key = refs?.join('\n') ?? '';
  useEffect(() => {
    setIds(undefined);
    if (!refs?.length) return;
    let alive = true;
    // Those the call may not send are left out here; it fails on them when it runs
    void Promise.all(refs.map((r) => toolReferenceIds(currentConv.value, messages.value, [r]).then(([id]) => id, () => undefined))).then((found) => alive && setIds(found.filter((x): x is string => !!x)));
    return () => {
      alive = false;
    };
    // oxlint-disable-next-line react/exhaustive-deps -- refs by their text
  }, [key]);
  const role = referenceRole(m) ?? 'content';
  return ids?.map((fileId) => ({ fileId, role }));
}

/** Where a call will save (plannedPlace); undefined while it is looked up too */
function usePlannedPlace(path: string | undefined): string | undefined {
  const [place, setPlace] = useState<string>();
  useEffect(() => {
    setPlace(undefined);
    let alive = true;
    void plannedPlace(currentConv.value, path).then((p) => alive && setPlace(p));
    return () => {
      alive = false;
    };
  }, [path]);
  return place;
}

/** What a generate_image call will send, before it runs */
export function PlannedRequest({ p }: { p: ToolPart }) {
  const input = plannedInput(p.input);
  const m = plannedModel(currentConv.value, input.model);
  const references = usePlannedReferences(input.reference_images, m);
  const saveTo = usePlannedPlace(input.path);
  return <RequestDetails req={plannedRequest(m, input, references)} planned saveTo={saveTo} open={p.state === 'approval-requested'} maxReferences={referenceMax(m) || undefined} />;
}
