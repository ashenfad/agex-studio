// What the checks and tests hand a Hub in place of a model and a worker.

/** One reply from a scripted model. */
export const step = (fields = {}) => ({
    kind: "model", text: "", thinking: "", tool_calls: [], fail: "", input_tokens: 0, ...fields,
});

/** A reply that calls one tool.
 *  @param {string} name @param {object} args */
export const use = (name, args) => step({ tool_calls: [{ name, args }] });

const asItIs = async image => image;

/** Where code would run, for a Hub whose agent runs none, and images stay
 *  as they are. */
export const noWorker = {
    worker: { target: "browser", factory() { throw new Error("Unexpected worker"); } },
    shrinking: run => run({ compact: asItIs, thumbnail: asItIs }),
};
