// kvsql's default opener keeps each database in kvsql/<id> in OPFS
// and its byte log on IndexedDB. Both names come from device-db.js.
import { openDefault, serve } from "@agex-ts/kvsql";
import { KV_PROCEDURES } from "../app-kv.js";

serve(openDefault, { procedures: KV_PROCEDURES });
postMessage("ready");
