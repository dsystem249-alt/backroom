import crypto from 'node:crypto';
import tls from 'node:tls';
import net from 'node:net';
/** Just enough SMTP to send a plain-text summary through the user's own mail account (TLS only). */
export async function sendMail({ host, port = 465, user, pass, from, to, subject, text, replyTo, messageId, attachments = [], ca }) {
  let sock = +port === 465 ? tls.connect({ host, port, servername: host, ca }) : net.connect({ host, port });
  let buf = '', wake; const onData = d => { buf += d; wake?.(); }; let err; const fail = e => { err = e; wake?.(); };
  const bind = s => { s.setTimeout(20000, () => fail(new Error('Mail server did not answer'))); s.on('data', onData); s.on('error', fail); s.on('close', () => fail(new Error('Mail server closed the connection'))); };
  bind(sock);
  const read = async () => { for (;;) { const m = buf.match(/^(?:\d{3}-.*\r?\n)*(\d{3}) .*\r?\n/); if (m) { buf = buf.slice(m[0].length); return { code: +m[1], text: m[0] }; } if (err) throw err; await new Promise(r => { wake = r; }); } };
  const cmd = async (line, ok) => { if (line != null) sock.write(line + '\r\n'); const r = await read(); if (!ok.includes(r.code)) throw new Error(`Mail server said: ${r.text.trim().slice(0, 200)}`); return r; };
  const clean = s => String(s).replace(/[\r\n]+/g, ' ');
  try {
    await cmd(null, [220]); await cmd('EHLO backroom.local', [250]);
    if (+port !== 465) {
      await cmd('STARTTLS', [220]); sock.removeAllListeners(); buf = ''; /* nothing sent before encryption counts */ sock = tls.connect({ socket: sock, servername: host, ca }); bind(sock);
      await new Promise((res, rej) => { sock.once('secureConnect', res); sock.once('error', rej); }); await cmd('EHLO backroom.local', [250]);
    }
    await cmd('AUTH LOGIN', [334]); await cmd(Buffer.from(user).toString('base64'), [334]); await cmd(Buffer.from(pass).toString('base64'), [235]);
    await cmd(`MAIL FROM:<${clean(from || user)}>`, [250]); await cmd(`RCPT TO:<${clean(to)}>`, [250, 251]); await cmd('DATA', [354]);
    const b64 = d => Buffer.from(d).toString('base64').replace(/.{76}/g, '$&\r\n'), part = 'br' + crypto.randomBytes(12).toString('hex'); const plain = `Content-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${b64(text)}`;
    const body = !attachments.length ? plain : `Content-Type: multipart/mixed; boundary="${part}"\r\n\r\n--${part}\r\n${plain}\r\n${attachments.map(f => `--${part}\r\nContent-Type: ${clean(f.type)}; name="${clean(f.name)}"\r\nContent-Disposition: attachment; filename="${clean(f.name)}"\r\nContent-Transfer-Encoding: base64\r\n\r\n${b64(f.data)}`).join('\r\n')}\r\n--${part}--`;
    sock.setTimeout(120000); await cmd(`From: Backroom <${clean(from || user)}>\r\nTo: <${clean(to)}>\r\n${replyTo ? `Reply-To: <${clean(replyTo)}>\r\n` : ''}${messageId ? `Message-ID: ${clean(messageId)}\r\n` : ''}Subject: =?UTF-8?B?${Buffer.from(clean(subject)).toString('base64')}?=\r\nDate: ${new Date().toUTCString()}\r\nMIME-Version: 1.0\r\n${body}\r\n.`, [250]);
    sock.write('QUIT\r\n');
  } finally { sock.removeAllListeners(); sock.on('error', () => {}); sock.end(); setTimeout(() => sock.destroy(), 500).unref(); }
}
