// Minimal SMTP sink for browser tests: accepts every message on loopback and
// writes it to test-results/mail/<n>.eml so a spec can read the link inside.
// Nothing is relayed anywhere. Only addresses at e2e.test are used.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";

const port = Number(process.env.E2E_SMTP_PORT ?? 2525);
const dir = path.resolve(import.meta.dirname, "../test-results/mail");
rmSync(dir, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });
let count = 0;

net
  .createServer((socket) => {
    socket.setEncoding("utf8");
    let buffer = "";
    let inData = false;
    let data = "";
    const reply = (line: string) => socket.write(`${line}\r\n`);
    reply("220 e2e-sink ESMTP");
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      let idx: number;
      while ((idx = buffer.indexOf("\r\n")) !== -1) {
        const line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        if (inData) {
          if (line === ".") {
            inData = false;
            count += 1;
            writeFileSync(path.join(dir, `${String(count).padStart(4, "0")}.eml`), data);
            data = "";
            reply("250 OK queued");
          } else {
            data += (line.startsWith("..") ? line.slice(1) : line) + "\n";
          }
          continue;
        }
        const cmd = line.slice(0, 4).toUpperCase();
        if (cmd === "EHLO") reply("250 e2e-sink");
        else if (cmd === "HELO") reply("250 e2e-sink");
        else if (cmd === "MAIL" || cmd === "RCPT" || cmd === "RSET" || cmd === "NOOP") reply("250 OK");
        else if (cmd === "DATA") {
          inData = true;
          reply("354 End data with <CR><LF>.<CR><LF>");
        } else if (cmd === "QUIT") {
          reply("221 Bye");
          socket.end();
        } else reply("502 Not implemented");
      }
    });
    socket.on("error", () => {});
  })
  .listen(port, "127.0.0.1", () => console.log(`smtp sink listening on ${port}`));
