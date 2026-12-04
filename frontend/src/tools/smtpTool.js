/**
 * SMTP tool — send generic email via any SMTP server (not just Gmail).
 * Requires SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS env vars.
 */
import nodemailer from 'nodemailer';

const transporters = new Map();

function getTransporter(ctx) {
  const host = ctx?.smtpHost || globalThis.process?.env?.SMTP_HOST;
  const port = ctx?.smtpPort ? Number(ctx.smtpPort) : globalThis.process?.env?.SMTP_PORT ? Number(globalThis.process?.env?.SMTP_PORT) : 587;
  const user = ctx?.smtpUser || globalThis.process?.env?.SMTP_USER;
  const pass = ctx?.smtpPass || globalThis.process?.env?.SMTP_PASS;
  const secure = ctx?.smtpSecure !== undefined ? ctx.smtpSecure : globalThis.process?.env?.SMTP_SECURE === 'true';
  if (!host || !user || !pass) {
    throw new Error('SMTP credentials not configured — set SMTP_HOST/SMTP_PORT/SMTP_USER/SMTP_PASS');
  }
  const key = `${host}:${port}:${user}`;
  if (!transporters.has(key)) {
    transporters.set(key, nodemailer.createTransport({ host, port, secure, auth:{user,pass} }));
  }
  return transporters.get(key);
}

export const smtpTool={
  schema:{
    type:'function',
    function:{
      name:'smtp_send_email',
      description:'Send an email via any SMTP server. Supports HTML and plain text.',
      parameters:{
        type:'object',
        properties:{
          to:{type:'string',description:'Recipient email address'},
          from:{type:'string',description:'Sender email address (defaults to SMTP_USER)'},
          subject:{type:'string',description:'Email subject'},
          text:{type:'string',description:'Plain text body'},
          html:{type:'string',description:'HTML body'},
          cc:{type:'string',description:'CC recipients'},
          bcc:{type:'string',description:'BCC recipients'},
          replyTo:{type:'string',description:'Reply-To address'},
        },
        required : ['to','subject'],
      },
    },
  },
  execute : async ({to , from , subject , text , html , cc , bcc , replyTo}, ctx)=>{
    const transporter=getTransporter(ctx);
    const info=await transporter.sendMail({
      from : from || globalThis.process?.env?.SMTP_USER,
      to,
      subject,
      ...(text?{text}:{}),
      ...(html?{html}:{}),
      ...(cc?{cc}:{}),
      ...(bcc?{bcc}:{}),
      ...(replyTo?{replyTo}:{}),
    });
    return{success:true,messageId :info.messageId ,accepted :info.accepted ,rejected :info.rejected};
  },
};
