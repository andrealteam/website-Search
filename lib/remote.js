// Gives DuckDB what it needs to read files from the internet, also on Vercel, where little can be taken for granted.
import fs from 'node:fs';
import path from 'node:path';
import tls from 'node:tls';
import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';

const EXTENSIONS = 'https://extensions.duckdb.org';
const quote = (value) => `'${value.replace(/\\/g, '/').replace(/'/g, "''")}'`;

// Runs one step and names it when it fails, so that the log and the page can say where it went wrong.
export async function step(name, work) {
  try {
    return await work();
  } catch (error) {
    error.step ??= name;
    throw error;
  }
}

// Fetched with Node.js instead of DuckDB's INSTALL. DuckDB still refuses a file without its makers' signature.
async function fetchExtension(connection, folder) {
  const [[version, platform]] = (await connection.runAndReadAll('SELECT version(), (SELECT platform FROM pragma_platform())')).getRows();
  const file = path.join(folder, `${version}-${platform}`, 'httpfs.duckdb_extension');
  if (fs.existsSync(file)) return file;
  const response = await fetch(`${EXTENSIONS}/${version}/${platform}/httpfs.duckdb_extension.gz`, { signal: AbortSignal.timeout(40000) });
  if (!response.ok) throw new Error(`${new URL(EXTENSIONS).host} answered ${response.status} for ${version} ${platform}`);
  const content = await promisify(gunzip)(Buffer.from(await response.arrayBuffer()));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(temp, content);
  fs.renameSync(temp, file);
  return file;
}

// folder: a writable folder, only given when running online.
export async function prepareRemote(connection, folder) {
  if (!folder) return connection.run('INSTALL httpfs; LOAD httpfs');
  const file = await step('fetching the network extension', () => fetchExtension(connection, folder));
  await step('loading the network extension', () => connection.run(`LOAD ${quote(file)}`));
  // Certificates that come with Node.js, because the system's own list may be missing.
  await step('preparing certificates', async () => {
    const certificates = path.join(folder, 'certificates.pem');
    fs.writeFileSync(certificates, tls.rootCertificates.join('\n'));
    await connection.run(`SET ca_cert_file = ${quote(certificates)}`);
  });
}
