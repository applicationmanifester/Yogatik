/**
 * multiLlmOrchestrator.js — Harness and orchestrate multiple LLMs in a single chat turn.
 *
 * Supports:
 * - synthesize: Fan out to all selected LLMs in parallel, then synthesize into one cohesive answer.
 * - best_of_n:  Run all selected LLMs in parallel, then judge & refine the strongest response.
 * - debate:     Gather diverse perspectives in parallel, then synthesize consensus & disagreements.
 */

import { streamMessage } from './api'
import { IMPECCABLE_UI_AUDIT_PROMPT } from './impeccableContext'
import { getSuperpowersSystemPrompt } from './superpowersWorkflow'
import { getBuildYourOwnXPrompt } from './buildYourOwnX'

export const ORCHESTRATION_MODES = [
  {
    id: 'synthesize',
    label: 'Parallel + Synthesize',
    desc: 'Query all selected LLMs concurrently and merge the best insights.',
  },
  {
    id: 'best_of_n',
    label: 'Best-of-N Judge',
    desc: 'Race all selected LLMs and select/refine the strongest answer.',
  },
  {
    id: 'debate',
    label: 'Panel Debate',
    desc: 'Compare viewpoints across models and highlight consensus vs. trade-offs.',
  },
  {
    id: 'superpowers',
    label: 'Superpowers (Spec → TDD → Review)',
    desc: 'Enforce Spec, Plan, TDD, and Code Review checkpoints across models.',
  },
  {
    id: 'impeccable_audit',
    label: 'Impeccable UI Critique',
    desc: 'Audit & polish UI/frontend output against anti-AI-slop design standards.',
  },
  {
    id: 'build_your_own_x',
    label: 'Build-Your-Own-X Track',
    desc: 'Step-by-step systems engineering with checkpoint tests & visualizers.',
  },
]

function runSingleModel({ provider, model, prompt, messages, systemPrompt, temperature }) {
  return new Promise((resolve) => {
    let text = ''
    let settled = false
    const finish = (ok, errMsg = null) => {
      if (settled) return
      settled = true
      resolve({
        provider,
        model,
        ok,
        text: text.trim(),
        error: errMsg,
      })
    }

    streamMessage(
      {
        message: prompt,
        messages,
        tools: false,
        use_tools: false,
        use_web_search: false,
        system_prompt: systemPrompt,
        temperature,
        provider,
        model: model || undefined,
      },
      (token) => {
        if (token) text += token
      },
      () => {},
      (finalText) => {
        if (!text.trim() && typeof finalText === 'string' && finalText.trim()) {
          text = finalText
        }
        finish(true)
      },
      (err) => finish(false, err?.message || String(err || 'Unknown error')),
    ).catch((err) => finish(false, err?.message || String(err || 'Stream failed')))
  })
}

function buildSynthesisPrompt(mode, userPrompt, results) {
  const successful = results.filter(r => r.ok && r.text)
  const failed = results.filter(r => !r.ok || !r.text)

  const responsesBlock = successful
    .map((r, i) => `### Model ${i + 1}: ${r.provider} / ${r.model}\n${r.text}`)
    .join('\n\n---\n\n')

  const failedNote = failed.length > 0
    ? `\n\n(Note: ${failed.map(f => `${f.provider}/${f.model}: ${f.error || 'empty response'}`).join('; ')})`
    : ''

  if (mode === 'best_of_n') {
    return `You are an expert AI judge. The user asked:\n"${userPrompt}"\n\nHere are ${successful.length} candidate responses from different LLMs:\n\n${responsesBlock}${failedNote}\n\nEvaluate them for accuracy, completeness, and clarity. Present the best possible final answer (either the winning response refined, or a superior version), and briefly note at the end which model(s) contributed the strongest points.`
  }

  if (mode === 'debate') {
    return `You are moderating a multi-LLM panel discussion. The user asked:\n"${userPrompt}"\n\nHere are the perspectives from ${successful.length} different LLMs:\n\n${responsesBlock}${failedNote}\n\nSynthesize a structured response that:\n1. Summarizes the **Consensus** across the models.\n2. Highlights **Key Differences / Trade-offs** where models diverged.\n3. Gives a clear **Final Recommendation**.`
  }

  if (mode === 'superpowers') {
    return `${getSuperpowersSystemPrompt('spec_plan_tdd_review')}\n\nThe user asked:\n"${userPrompt}"\n\nHere are ${successful.length} model proposals:\n\n${responsesBlock}${failedNote}\n\nSynthesize these into a single, disciplined response following the 4 Superpowers stages (Spec, Plan, TDD, Review).`
  }

  if (mode === 'impeccable_audit') {
    return `${IMPECCABLE_UI_AUDIT_PROMPT}\n\nThe user asked:\n"${userPrompt}"\n\nHere are ${successful.length} UI/design proposals:\n\n${responsesBlock}${failedNote}\n\nCritique each against the Impeccable checklist, eliminate any AI slop, and output the polished, production-grade result.`
  }

  if (mode === 'build_your_own_x') {
    return `${getBuildYourOwnXPrompt()}\n\nThe user asked:\n"${userPrompt}"\n\nHere are ${successful.length} model implementations:\n\n${responsesBlock}${failedNote}\n\nSynthesize the cleanest, idiomatic implementation with a runnable checkpoint test, an under-the-hood visualizer, and a brief reference comparison.`
  }

  // Default: 'synthesize'
  return `You are an expert orchestrator synthesizing outputs from ${successful.length} different LLMs. The user asked:\n"${userPrompt}"\n\nHere are the individual model responses:\n\n${responsesBlock}${failedNote}\n\nCombine the strongest insights, code, and reasoning from all models into one cohesive, accurate, and well-structured final answer. Do not mention the orchestration process unless helpful.`
}

/**
 * Orchestrate multiple LLMs for a single chat turn.
 */
export async function orchestrateMultiLlm({
  prompt,
  messages,
  models,
  mode = 'synthesize',
  systemPrompt,
  temperature,
  activeProvider,
  activeModel,
  onToken,
  onStatus,
  onDone,
  onError,
}) {
  if (!Array.isArray(models) || models.length < 2) {
    throw new Error('Select at least 2 LLMs to orchestrate.')
  }

  const labelList = models.map(m => `${m.model || m.provider}`).join(', ')
  onStatus?.(`Orchestrating ${models.length} LLMs in parallel (${labelList})…`)

  const results = await Promise.all(
    models.map(m =>
      runSingleModel({
        provider: m.provider,
        model: m.model,
        prompt,
        messages,
        systemPrompt,
        temperature,
      }),
    ),
  )

  const successful = results.filter(r => r.ok && r.text)
  if (successful.length === 0) {
    const errSummary = results.map(r => `${r.provider}/${r.model}: ${r.error || 'no output'}`).join('; ')
    const err = new Error(`All selected LLMs failed: ${errSummary}`)
    onError?.(err)
    return
  }

  // If only 1 succeeded, stream it directly without needing a synthesis call
  if (successful.length === 1) {
    const only = successful[0]
    const header = `> **Multi-LLM (${only.provider} / ${only.model}):**\n\n`
    onToken?.(header + only.text)
    onDone?.(header + only.text, { orchestrated: true, models: results })
    return
  }

  const synthProvider = activeProvider || successful[0].provider
  const synthModel = activeModel || successful[0].model
  onStatus?.(`Synthesizing ${successful.length}/${models.length} LLM responses with ${synthModel || synthProvider}…`)

  const synthPrompt = buildSynthesisPrompt(mode, prompt, results)
  let finalContent = ''

  await streamMessage(
    {
      message: synthPrompt,
      messages: [{ role: 'user', content: synthPrompt }],
      tools: false,
      use_tools: false,
      use_web_search: false,
      system_prompt: 'You are a master AI orchestrator. Synthesize multiple LLM outputs clearly and accurately.',
      temperature,
      provider: synthProvider,
      model: synthModel || undefined,
    },
    (token) => {
      finalContent += token
      onToken?.(token)
    },
    () => {},
    () => {
      onDone?.(finalContent, { orchestrated: true, mode, models: results })
    },
    (err) => {
      onError?.(err)
    },
  )
}
