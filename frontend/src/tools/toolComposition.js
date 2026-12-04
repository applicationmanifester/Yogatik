/**
 * toolComposition.js
 *
 * Tool composition utilities for Yogatik AI agent tools.
 * Enables chaining multiple tools together where the output of one
 * becomes (or augments) the input of the next.
 *
 * Supports:
 *   - Sequential pipeline: toolA -> toolB -> toolC
 *   - Field mapping between steps (output field -> input field)
 *   - Error handling per step (continue or abort on failure)
 *   - Context threading through all steps
 */

export class CompositionError extends Error {
  constructor(message, stepIndex, stepName, originalError) {
    super(message);
    this.name = 'CompositionError';
    this.stepIndex = stepIndex;
    this.stepName = stepName;
    this.originalError = originalError;
  }
}

/**
 * A single step in a composition pipeline.
 * @typedef {object} CompositionStep
 * @property {string} tool - tool name to execute
 * @property {object} [args] - static arguments merged into every call
 * @property {object} [fieldMap] - map of outputField -> inputField for chaining
 * @property {boolean} [optional] - if true, failure won't abort the pipeline
 * @property {function} [transform] - (result, ctx) => args for next step
 */

/**
 * Execute a composition pipeline of tools sequentially.
 *
 * @param {Function} executeTool - the executeTool dispatcher (name, args, ctx) => Promise
 * @param {CompositionStep[]} steps - ordered steps
 * @param {object} initialArgs - initial arguments for the first step
 * @param {object} ctx - execution context (signal, abort, etc.)
 * @param {object} options - { abortOnError (default true), passThrough (default false) }
 * @returns {Promise<{ results: object[], finalResult: any, context: object }>}
 */
export async function composeTools(executeTool, steps, initialArgs = {}, ctx = {}, options = {}) {
  const abortOnError = options.abortOnError !== false;
  const passThrough = options.passThrough !== false;

  const results = [];
  let context = { ...initialArgs };
  let finalResult = null;

  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    const stepArgs = { ...step.args };

    // Apply field mapping from previous result
    if (step.fieldMap && finalResult) {
      for (const [outputField, inputField] of Object.entries(step.fieldMap)) {
        if (finalResult && outputField in finalResult) {
          stepArgs[inputField] = finalResult[outputField];
        }
      }
    }

    // Apply custom transform if provided
    if (step.transform && finalResult !== null) {
      const transformed = step.transform(finalResult, context);
      if (transformed && typeof transformed === 'object') {
        Object.assign(stepArgs, transformed);
      }
    }

    // Merge pass-through context (initial args not overridden by step)
    if (passThrough) {
      for (const [k, v] of Object.entries(context)) {
        if (!(k in stepArgs)) {
          stepArgs[k] = v;
        }
      }
    }

    try {
      const result = await executeTool(step.tool, stepArgs, ctx);
      finalResult = result;
      results.push({ stepIndex: i, tool: step.tool, success: true, result });
      context = { ...context, ...stepArgs, ...(result || {}) };
    } catch (err) {
      const entry = {
        stepIndex: i,
        tool: step.tool,
        success: false,
        error: err?.message || String(err) || `${step.tool} failed`,
      };
      results.push(entry);

      if (abortOnError && !step.optional) {
        throw new CompositionError(
          `Pipeline aborted at step ${i} (${step.tool}): ${entry.error}`,
          i,
          step.tool,
          err
        );
      }
      // Continue with optional step failure; finalResult stays as last success
    }
  }

  return { results, finalResult, context };
}

/**
 * Create a simple two-tool pipeline: fetch then process.
 * Convenience wrapper around composeTools.
 * @param {Function} executeTool
 * @param {string} fetchTool - name of fetch/retrieve tool
 * @param {string} processTool - name of process/transform tool
 * @param {object} fetchArgs - args for fetch tool
 * @param {object} processArgs - static args for process tool
 * @param {object} fieldMap - e.g. { data: 'input' } maps fetch output.data -> process input
 * @param {object} ctx
 * @returns {Promise<...>}
 */
export async function pipeTwo(
  executeTool,
  fetchTool,
  processTool,
  fetchArgs,
  processArgs = {},
  fieldMap = {},
  ctx = {}
) {
  return composeTools(executeTool, [
    { tool: fetchTool, args: fetchArgs },
    { tool: processTool, args: processArgs, fieldMap },
  ], {}, ctx);
}

export default {
  composeTools,
  pipeTwo,
  CompositionError,
};