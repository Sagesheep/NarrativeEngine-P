import { useMemo } from 'react';
import type { AIPreset, LLMProvider } from '../../types';
import { ROUTABLE_STEPS, ROUTE_SLOTS, type RouteSlot } from '../../services/llm/stepRouting';

const SLOT_NAMES: Record<RouteSlot, string> = {
  story: 'Story AI',
  summarizer: 'Summarizer AI',
  utility: 'Utility AI',
  auxiliary: 'Auxiliary AI',
  custom1: 'Custom slot 1',
  custom2: 'Custom slot 2',
};

function slotProviderId(preset: AIPreset, slot: RouteSlot): string | undefined {
  switch (slot) {
    case 'story': return preset.storyAIProviderId;
    case 'summarizer': return preset.summarizerAIProviderId;
    case 'utility': return preset.utilityAIProviderId;
    case 'auxiliary': return preset.auxiliaryAIProviderId;
    case 'custom1': return preset.customAI1ProviderId;
    case 'custom2': return preset.customAI2ProviderId;
  }
}

function slotDisplayName(preset: AIPreset, slot: RouteSlot): string {
  if (slot === 'custom1' && preset.customAI1Name?.trim()) return preset.customAI1Name.trim();
  if (slot === 'custom2' && preset.customAI2Name?.trim()) return preset.customAI2Name.trim();
  return SLOT_NAMES[slot];
}

/**
 * Per-step model routing: one dropdown per AI step, choosing which preset slot
 * runs it. "Default" keeps the slot the app already uses for that step.
 */
export function StepRoutingPanel({ preset, providers, onUpdate }: {
  preset: AIPreset;
  providers: LLMProvider[];
  onUpdate: (patch: Partial<AIPreset>) => void;
}) {
  const saved = preset.stepRoutes;
  const routes = useMemo(() => saved ?? {}, [saved]);

  // Known steps, grouped.
  const groups = useMemo(() => {
    const steps = [...ROUTABLE_STEPS];
    const known = new Set(steps.map(s => s.label));
    // Routes saved for a step that has not run on this device still show.
    for (const label of Object.keys(routes)) {
      if (!known.has(label)) steps.push({ label, name: label, group: 'Other' });
    }
    const byGroup = new Map<string, typeof steps>();
    for (const s of steps) {
      const list = byGroup.get(s.group) ?? [];
      list.push(s);
      byGroup.set(s.group, list);
    }
    return [...byGroup.entries()];
  }, [routes]);

  const modelName = (slot: RouteSlot) => {
    const id = slotProviderId(preset, slot);
    const p = id ? providers.find(x => x.id === id) : undefined;
    return p ? (p.label || p.modelName || p.endpoint) : 'not set';
  };

  const setRoute = (label: string, slot: RouteSlot | '') => {
    const next = { ...routes };
    if (slot) next[label] = slot;
    else delete next[label];
    onUpdate({ stepRoutes: next });
  };

  const routedCount = Object.keys(routes).length;

  return (
    <div className="mb-6 border border-border p-3" data-testid="step-routing">
      <div className="flex items-center justify-between mb-1">
        <span className="text-[10px] text-text-dim uppercase tracking-wider">Step routing — which AI runs each step</span>
        {routedCount > 0 && (
          <button
            type="button"
            onClick={() => onUpdate({ stepRoutes: {} })}
            className="text-[10px] text-text-dim hover:text-danger uppercase tracking-wider focus:outline-none"
          >
            Reset all ({routedCount})
          </button>
        )}
      </div>
      <p className="mb-3 text-[10px] text-text-dim">
        Leave a step on Default to keep the AI the app picks for it. Pick a slot to move just that step,
        for example Chapter seal to a custom slot. If the chosen slot has no model, the step uses its default.
        Image reading stays on Vision AI.
      </p>
      <div className="space-y-3">
        {groups.map(([group, steps]) => (
          <div key={group}>
            <div className="text-[9px] text-terminal uppercase tracking-wider mb-1">{group}</div>
            <div className="grid grid-cols-1 lg:grid-cols-2 2xl:grid-cols-3 gap-x-6 gap-y-1">
              {steps.map(step => {
                const value = routes[step.label] ?? '';
                return (
                  <div key={step.label} className="flex items-center gap-2 text-xs py-0.5" title={step.label}>
                    <span className={`flex-1 truncate ${value ? 'text-text-primary' : 'text-text-dim'}`}>{step.name}</span>
                    <select
                      value={value}
                      aria-label={`AI for ${step.name}`}
                      data-testid={`step-route-${step.label}`}
                      onChange={(e) => setRoute(step.label, e.target.value as RouteSlot | '')}
                      className={`w-44 bg-surface border px-2 py-1 text-[11px] focus:border-terminal focus:outline-none appearance-none ${value ? 'border-terminal text-text-primary' : 'border-border text-text-dim'}`}
                    >
                      <option value="">Default</option>
                      {ROUTE_SLOTS.map(slot => (
                        <option key={slot} value={slot}>{slotDisplayName(preset, slot)} ({modelName(slot)})</option>
                      ))}
                    </select>
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
