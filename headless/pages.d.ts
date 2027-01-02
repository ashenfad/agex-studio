/**
 * The Hub's pages, in the browsers it runs: what each imports by its own
 * address, from the files it's served, and keeps on its `window`. A check
 * or a job sees only its own page's.
 */

declare module "*/rtc.js" {
    export const answerPeer: typeof import("../src/lib/hub/pairing/rtc.js").answerPeer;
}
declare module "*/esbuild-bridge.js" {
    export const runEsbuild: typeof import("../src/lib/esbuild-bridge.js").runEsbuild;
}
declare module "*/opus.js" {
    export const speechToOpus: typeof import("../src/lib/ogg-opus.js").speechToOpus;
}
declare module "*/grid.js" {
    export const tileGrid: typeof import("../src/lib/grid.js").tileGrid;
}
declare module "*/image-fit.js" {
    export const shrinkImage: typeof import("../src/lib/image-fit.js").shrinkImage;
    export const reencode: typeof import("../src/lib/image-fit.js").reencode;
}
declare module "*/document.js" {
    export const openDocument: typeof import("../src/lib/pdf-document.js").openDocument;
}
/** pdf.js, from its CDN: untyped, as `Window.pdfjsLib` is. */
declare module "*/pdf.mjs";

interface Uint8ArrayConstructor { fromBase64(text: string): Uint8Array<ArrayBuffer> }
interface Uint8Array { toBase64(): string }

interface Window {
    /** Code's own page (`chromium/index.js`). */
    reply: (message: unknown) => void;
    failWorker: () => void;
    fromWorker: (message: unknown) => void;
    /** A PDF's (`chromium/pdf.js`). */
    pdf: import("../src/lib/pdf-document.js").PdfDocument;
    /** A device's connection (`pairing/rtc.mjs`). */
    peer: Awaited<ReturnType<typeof import("../src/lib/hub/pairing/rtc.js").answerPeer>>;
    link: Awaited<ReturnType<Window["peer"]["connect"]>>;
    /** An app test's (`src/lib/hub/test-page.js`). */
    hubEvent: (id: number, event: unknown) => void;
    testApp: (call: { args: Record<string, unknown>, app: import("../src/lib/app-files.js").AppFiles, variables: Record<string, string> })
        => ReturnType<typeof import("../src/lib/test-app-run.js").testApp>;
}
