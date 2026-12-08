// Prints a 5-minute development token signed with .dev-keys/private.pem.
// Usage: AGENT_ID=atlas-analyst TENANT_ID=tenant-a pnpm -s token
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { importPKCS8, SignJWT } from 'jose';

const agentId = process.env.AGENT_ID ?? 'finance-agent';
const tenantId = process.env.TENANT_ID ?? 'tenant-a';
const key = await importPKCS8(await readFile('.dev-keys/private.pem', 'utf8'), 'EdDSA');
const token = await new SignJWT({ tenantId, agentId })
  .setProtectedHeader({ alg: 'EdDSA', kid: 'dev-key' })
  .setSubject(agentId)
  .setIssuer('agent-guardrail-lab')
  .setAudience('guardrail-api')
  .setIssuedAt()
  // The API rejects tokens that live longer than 5 minutes.
  .setExpirationTime('5m')
  .setJti(randomUUID())
  .sign(key);
process.stdout.write(token + '\n');
