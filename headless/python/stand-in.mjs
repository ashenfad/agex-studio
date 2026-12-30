// Stands in for `program.py` in `program.test.mjs`, where there's no Python.
// A script here is a list of steps, as JSON: ["ask", name, args], ["print",
// text], ["die"], ["garbage"], ["hang"], or ["wait"] for a stop.
let left = Buffer.alloc(0);
/** @type {Map<number, (message: [any, Buffer]) => void>} */
const waiting = new Map();
const [options] = process.argv.slice(-1);

function send(head, ...parts) {
    const text = Buffer.from(JSON.stringify({ ...head, n: parts.reduce((sum, part) => sum + part.length, 0) }));
    const size = Buffer.alloc(4);
    size.writeUInt32BE(text.length);
    // In pieces, as a pipe may bring them.
    for (const part of [size, text, ...parts]) for (let at = 0; at < part.length; at += 7) process.stdout.write(part.subarray(at, at + 7));
}

async function run(head, body) {
    const { id } = head;
    const heard = () => new Promise((resolve) => waiting.set(id, resolve));
    const out = [];
    const steps = JSON.parse(body.subarray(0, head.code).toString());
    for (const [step, ...rest] of steps) {
        if (step === "print") out.push(rest[0]);
        else if (step === "tell") out.push(JSON.stringify({ argv: head.argv, cwd: head.cwd, file: head.file, db: head.db, stdin: body.subarray(head.code).toString(), env: Object.keys(process.env).sort(), options: JSON.parse(options), pid: process.pid }));
        else if (step === "die") process.exit(7);
        else if (step === "garbage") process.stdout.write("not a message, but long enough to be read as one");
        else if (step === "hang") await new Promise(() => {});
        else if (step === "wait") await heard();
        else if (step === "ask") {
            const answered = heard();
            send({ t: "ask", id, ask: rest[0], args: rest[1] ?? [] }, Buffer.from(rest[2] ?? ""));
            const [answer, data] = await answered;
            out.push(answer.raw ? String(data) : JSON.stringify(answer.error ? { error: answer.error, code: answer.code } : answer.value));
        }
    }
    /** @type {[number, string?, string?]} */
    const last = steps.at(-1)?.[0] === "exit" ? steps.at(-1).slice(1) : [0, "", ""];
    const text = Buffer.from(out.join("\n")), error = Buffer.from(last[1] ?? "");
    send({ t: "done", id, exit: last[0], notes: last[2] ?? "", out: text.length }, text, error);
}

process.stdin.on("data", (chunk) => {
    left = Buffer.concat([left, Buffer.from(chunk)]);
    for (;;) {
        if (left.length < 4) return;
        const size = left.readUInt32BE();
        if (left.length < 4 + size) return;
        const head = JSON.parse(left.subarray(4, 4 + size).toString());
        if (left.length < 4 + size + head.n) return;
        const body = Buffer.from(left.subarray(4 + size, 4 + size + head.n));
        left = left.subarray(4 + size + head.n);
        if (head.t === "run") void run(head, body);
        else waiting.get(head.id)?.([head, body]);
    }
});
process.stdin.on("end", () => process.exit());
