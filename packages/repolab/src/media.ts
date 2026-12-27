import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { Resvg } from '@resvg/resvg-js';
import { getReportSnapshot } from './context-pack.js';
import { buildDeterministicDiagram } from './ai-features.js';
import type { RepoLabReport } from './types.js';

const execFileAsync = promisify(execFile);

export interface VideoScene {
  index: number;
  title: string;
  narration: string;
  caption: string;
  startSec: number;
  endSec: number;
  sourceFiles: string[];
}

export interface VideoStoryboard {
  repositoryName: string;
  commitId: string;
  contentIdentity: string | null;
  totalDurationSec: number;
  scenes: VideoScene[];
  srtCaptions: string;
  vttCaptions: string;
}

export interface VideoRenderArtifact {
  aspectRatio: '16:9' | '9:16';
  width: number;
  height: number;
  filePath: string;
  bytesWritten: number;
}

export interface VideoRenderResult {
  status: 'rendered' | 'prerequisite_missing' | 'error';
  missingPrerequisites: string[];
  storyboard: VideoStoryboard;
  landscape?: VideoRenderArtifact;
  vertical?: VideoRenderArtifact;
  srtPath: string;
  vttPath: string;
  errorMessage?: string;
}

function escapeXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function formatSrtTimestamp(seconds: number): string {
  const msTotal = Math.max(0, Math.round(seconds * 1000));
  const ms = msTotal % 1000;
  const sTotal = Math.floor(msTotal / 1000);
  const s = sTotal % 60;
  const mTotal = Math.floor(sTotal / 60);
  const m = mTotal % 60;
  const h = Math.floor(mTotal / 60);
  const pad = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${pad(h)}:${pad(m)}:${pad(s)},${pad(ms, 3)}`;
}

function formatVttTimestamp(seconds: number): string {
  return formatSrtTimestamp(seconds).replace(',', '.');
}

export function buildVideoStoryboard(
  report: RepoLabReport,
  targetDurationSec = 60,
): VideoStoryboard {
  const snapshot = getReportSnapshot(report);
  const diagram = buildDeterministicDiagram(report);
  const entryModules = snapshot.modules.filter(
    (m) => m.inDegree === 0 || (m.frameworks && m.frameworks.length > 0),
  );
  const topHub = [...snapshot.modules].sort(
    (a, b) => b.inDegree + b.outDegree - (a.inDegree + a.outDegree),
  )[0];

  const rawScenes: Array<{ title: string; narration: string; sourceFiles: string[] }> = [
    {
      title: `${snapshot.meta.repositoryName} Overview`,
      narration: `Welcome to ${snapshot.meta.repositoryName} at revision ${snapshot.meta.commitId.slice(0, 7)}. RepoLab mapped ${snapshot.stats.moduleCount} source modules and ${snapshot.stats.edgeCount} verified dependency edges.`,
      sourceFiles: snapshot.modules.slice(0, 3).map((m) => m.id),
    },
    {
      title: 'Entry Points & Interfaces',
      narration:
        entryModules.length > 0
          ? `Execution enters through ${entryModules.slice(0, 3).map((m) => m.id).join(', ')}.`
          : 'No explicit framework routes or root entry modules were isolated in this view.',
      sourceFiles: entryModules.slice(0, 3).map((m) => m.id),
    },
    {
      title: 'Architectural Components',
      narration: `The codebase organizes cleanly into ${diagram.components.length} architectural component group(s), linked by ${diagram.connections.length} inter-component flow(s).`,
      sourceFiles: diagram.components.slice(0, 3).flatMap((c) => c.files.slice(0, 1)),
    },
    {
      title: 'Core Hub & Coupling',
      narration: topHub
        ? `${topHub.id} acts as a primary structural hub with ${topHub.inDegree} inbound callers and ${topHub.outDegree} outbound dependencies.`
        : 'Dependency fan-in and fan-out remain evenly distributed across modules.',
      sourceFiles: topHub ? [topHub.id] : [],
    },
    {
      title: 'Cycles & Coverage Health',
      narration:
        snapshot.cycles.length > 0
          ? `Static analysis detected ${snapshot.cycles.length} circular dependency group(s) and ${snapshot.stats.unresolvedCount} unresolved or dynamic import boundaries.`
          : `Zero dependency cycles were detected, with completeness reported as ${snapshot.meta.completeness}.`,
      sourceFiles: snapshot.cycles[0]?.members.slice(0, 3) ?? [],
    },
  ];

  const stepSec = Math.max(8, Math.round(targetDurationSec / rawScenes.length));
  const scenes: VideoScene[] = rawScenes.map((s, idx) => {
    const startSec = idx * stepSec;
    const endSec = (idx + 1) * stepSec;
    return {
      index: idx + 1,
      title: s.title,
      narration: s.narration,
      caption: `${s.title}: ${s.narration}`,
      startSec,
      endSec,
      sourceFiles: s.sourceFiles,
    };
  });

  const srtLines: string[] = [];
  const vttLines: string[] = ['WEBVTT', ''];
  for (const sc of scenes) {
    srtLines.push(String(sc.index));
    srtLines.push(`${formatSrtTimestamp(sc.startSec)} --> ${formatSrtTimestamp(sc.endSec)}`);
    srtLines.push(sc.caption);
    srtLines.push('');

    vttLines.push(`${formatVttTimestamp(sc.startSec)} --> ${formatVttTimestamp(sc.endSec)}`);
    vttLines.push(sc.caption);
    vttLines.push('');
  }

  return {
    repositoryName: snapshot.meta.repositoryName,
    commitId: snapshot.meta.commitId,
    contentIdentity: snapshot.meta.provenance?.contentIdentity ?? null,
    totalDurationSec: scenes.length * stepSec,
    scenes,
    srtCaptions: srtLines.join('\n'),
    vttCaptions: vttLines.join('\n'),
  };
}

// Scanning the entire Windows font collection for each frame can take minutes.
const fontFiles = ['segoeui.ttf', 'segoeuib.ttf', 'consola.ttf'].map(file =>
  path.join(process.env.WINDIR || 'C:/Windows', 'Fonts', file));
const sceneFonts = process.platform === 'win32' && fontFiles.every(file => existsSync(file))
  ? { loadSystemFonts: false, fontFiles, defaultFontFamily: 'Segoe UI', sansSerifFamily: 'Segoe UI', monospaceFamily: 'Consolas' }
  : undefined;

function renderScenePng(
  scene: VideoScene,
  width: number,
  height: number,
  repoName: string,
  commitId: string,
): Buffer {
  const isVertical = height > width;
  const titleSize = isVertical ? 34 : 36;
  const bodySize = isVertical ? 22 : 20;
  const filesText = scene.sourceFiles.length > 0 ? scene.sourceFiles.join(', ') : 'snapshot-level';
  const words = scene.narration.split(' ');
  const wrappedLines: string[] = [];
  const maxChars = isVertical ? 38 : 68;
  let line = '';
  for (const w of words) {
    if ((line + ' ' + w).trim().length > maxChars) {
      wrappedLines.push(line.trim());
      line = w;
    } else {
      line = (line + ' ' + w).trim();
    }
  }
  if (line.trim()) wrappedLines.push(line.trim());

  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    `<rect width="${width}" height="${height}" fill="#0b1120"/>`,
    `<rect x="36" y="36" width="${width - 72}" height="${height - 72}" rx="18" fill="#111827" stroke="#334155" stroke-width="2"/>`,
    `<text x="72" y="100" fill="#38bdf8" font-family="sans-serif" font-size="20" font-weight="bold">RepoLab Explainer • ${escapeXml(repoName)} (${escapeXml(commitId.slice(0, 7))})</text>`,
    `<text x="72" y="165" fill="#f8fafc" font-family="sans-serif" font-size="${titleSize}" font-weight="bold">${scene.index}. ${escapeXml(scene.title)}</text>`,
    ...wrappedLines.map(
      (ln, idx) =>
        `<text x="72" y="${235 + idx * (bodySize + 12)}" fill="#cbd5e1" font-family="sans-serif" font-size="${bodySize}">${escapeXml(ln)}</text>`,
    ),
    `<text x="72" y="${height - 105}" fill="#94a3b8" font-family="monospace" font-size="16">Sources: ${escapeXml(filesText.slice(0, 90))}</text>`,
    `<text x="72" y="${height - 70}" fill="#64748b" font-family="sans-serif" font-size="15">Scene ${scene.index} (${scene.startSec}s–${scene.endSec}s)</text>`,
    '</svg>',
  ].join('\n');

  const resvg = new Resvg(svg, { font: sceneFonts, fitTo: { mode: 'width', value: width } });
  return Buffer.from(resvg.render().asPng());
}

function createSilentWavBuffer(durationSec: number, sampleRate = 16000): Buffer {
  const numSamples = Math.max(1, Math.round(durationSec * sampleRate));
  const dataBytes = numSamples * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataBytes, 40);
  return buf;
}

async function synthesizeSpeech(text: string): Promise<Buffer> {
  const eleven = process.env.ELEVENLABS_API_KEY;
  const voice = encodeURIComponent(process.env.ELEVENLABS_VOICE_ID || '21m00Tcm4TlvDq8ikWAM');
  const url = eleven
    ? 'https://api.elevenlabs.io/v1/text-to-speech/' + voice
    : 'https://api.openai.com/v1/audio/speech';
  const headers: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'audio/mpeg' };
  if (eleven) headers['xi-api-key'] = eleven;
  else headers.Authorization = 'Bearer ' + process.env.OPENAI_API_KEY;
  const body = eleven ? { text, model_id: 'eleven_multilingual_v2' } : {
    input: text, voice: 'alloy', model: process.env.REPOLAB_TTS_MODEL || 'gpt-4o-mini-tts', response_format: 'mp3',
  };
  const response = await fetch(url, {
    method: 'POST', headers, body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(45000),
  });
  if (!response.ok) throw new Error('Narration failed (HTTP ' + response.status + '). Check the configured speech provider.');
  return Buffer.from(await response.arrayBuffer());
}

async function execFfmpeg(bin: string, args: string[], timeout: number): Promise<void> {
  if (process.platform === 'win32' && bin.toLowerCase().endsWith('.cmd')) {
    await execFileAsync('cmd.exe', ['/d', '/c', bin, ...args], { windowsHide: true, timeout });
    return;
  }
  await execFileAsync(bin, args, { windowsHide: true, timeout });
}

async function resolveFfmpegExecutable(overridePath?: string): Promise<string | null> {
  const candidates = [
    overridePath,
    process.env.REPOLAB_FFMPEG_PATH,
    process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg',
    'ffmpeg',
  ].filter((x): x is string => Boolean(x && x.trim().length > 0));

  for (const bin of candidates) {
    if (path.isAbsolute(bin) && !existsSync(bin)) continue;
    try {
      await execFfmpeg(bin, ['-version'], 5000);
      return bin;
    } catch {
      // try next candidate
    }
  }
  return null;
}

export async function renderExplainerVideos(options: {
  report: RepoLabReport;
  outDir: string;
  targetDurationSec?: number;
  ffmpegPath?: string;
  ttsTextOverride?: string;
  silent?: boolean;
  allowSilentAudioFallback?: boolean;
}): Promise<VideoRenderResult> {
  mkdirSync(options.outDir, { recursive: true });
  const storyboard = buildVideoStoryboard(options.report, Math.min(120, Math.max(40, Number(options.targetDurationSec) || 60)));

  const srtPath = path.join(options.outDir, 'captions.srt');
  const vttPath = path.join(options.outDir, 'captions.vtt');
  writeFileSync(srtPath, storyboard.srtCaptions, 'utf8');
  writeFileSync(vttPath, storyboard.vttCaptions, 'utf8');

  // Generate deterministic PNG scene frames for both 16:9 and 9:16 offline
  const landscapeDir = path.join(options.outDir, 'frames-16x9');
  const verticalDir = path.join(options.outDir, 'frames-9x16');
  mkdirSync(landscapeDir, { recursive: true });
  mkdirSync(verticalDir, { recursive: true });

  for (const sc of storyboard.scenes) {
    const num = String(sc.index).padStart(2, '0');
    writeFileSync(
      path.join(landscapeDir, `scene-${num}.png`),
      renderScenePng(sc, 1280, 720, storyboard.repositoryName, storyboard.commitId),
    );
    writeFileSync(
      path.join(verticalDir, `scene-${num}.png`),
      renderScenePng(sc, 720, 1280, storyboard.repositoryName, storyboard.commitId),
    );
  }

  const missing: string[] = [];
  const hasTtsKey = Boolean(process.env.ELEVENLABS_API_KEY || process.env.OPENAI_API_KEY);
  if (!hasTtsKey && !options.silent && !options.allowSilentAudioFallback) {
    missing.push('TTS provider key (ELEVENLABS_API_KEY or OPENAI_API_KEY)');
  }

  const ffmpegBin = await resolveFfmpegExecutable(options.ffmpegPath);
  if (!ffmpegBin) {
    missing.push('ffmpeg binary on PATH or REPOLAB_FFMPEG_PATH');
  }

  if (missing.length > 0) {
    return {
      status: 'prerequisite_missing',
      missingPrerequisites: missing,
      storyboard,
      srtPath,
      vttPath,
      errorMessage: `Generated storyboard, SRT/VTT captions, and 16:9/9:16 PNG frames, but native MP4 rendering cannot run without: ${missing.join('; ')}.`,
    };
  }

  const audioPath = path.join(options.outDir, 'narration.wav');
  try {
    if (options.silent || !hasTtsKey) {
      writeFileSync(audioPath, createSilentWavBuffer(storyboard.totalDurationSec));
    } else {
      // Align narration to the same scene boundaries used for SRT, VTT and frames.
      const inputs: string[] = [];
      const filters: string[] = [];
      const segments: string[] = [];
      const clips = options.ttsTextOverride
        ? [{ narration: options.ttsTextOverride, startSec: 0, endSec: storyboard.totalDurationSec }]
        : storyboard.scenes;
      for (const [i, scene] of clips.entries()) {
        const file = path.join(options.outDir, 'voice-' + i + '.mp3');
        writeFileSync(file, await synthesizeSpeech(scene.narration));
        inputs.push('-i', file);
        filters.push(`[${i}:a]aresample=44100,apad,atrim=duration=${scene.endSec - scene.startSec},asetpts=PTS-STARTPTS[a${i}]`);
        segments.push('[a' + i + ']');
      }
      filters.push(segments.join('') + 'concat=n=' + clips.length + ':v=0:a=1[voice]');
      await execFfmpeg(ffmpegBin!, ['-y', ...inputs, '-filter_complex', filters.join(';'), '-map', '[voice]', audioPath], 60000);
    }
  } catch (err) {
    return { status: 'error', storyboard, srtPath, vttPath, missingPrerequisites: [],
      errorMessage: (err as Error).message };
  }

  const perSceneSec = storyboard.totalDurationSec / Math.max(1, storyboard.scenes.length);
  const fpsInput = (1 / Math.max(1, perSceneSec)).toFixed(4);
  const escapedSrt = srtPath.replace(/\\/g, '/').replace(/:/g, '\\:');

  const renderVariant = async (
    frameDir: string,
    filename: string,
    width: number,
    height: number,
    aspectRatio: '16:9' | '9:16',
  ): Promise<VideoRenderArtifact> => {
    const outFile = path.join(options.outDir, filename);
    const args = [
      '-y',
      '-start_number', '1',
      '-framerate',
      fpsInput,
      '-i',
      path.join(frameDir, 'scene-%02d.png'),
      '-i',
      audioPath,
      '-vf',
      `scale=${width}:${height},subtitles='${escapedSrt}'`,
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-r',
      '24',
      '-c:a',
      'aac',
      '-movflags', '+faststart',
      '-shortest',
      '-t',
      String(storyboard.totalDurationSec),
      outFile,
    ];
    await execFfmpeg(ffmpegBin!, args, 120_000);
    const bytes = existsSync(outFile) ? (await import('node:fs')).statSync(outFile).size : 0;
    return { aspectRatio, width, height, filePath: outFile, bytesWritten: bytes };
  };

  try {
    const landscape = await renderVariant(landscapeDir, 'explainer-16x9.mp4', 1280, 720, '16:9');
    const vertical = await renderVariant(verticalDir, 'explainer-9x16.mp4', 720, 1280, '9:16');
    return {
      status: 'rendered',
      missingPrerequisites: [],
      storyboard,
      landscape,
      vertical,
      srtPath,
      vttPath,
    };
  } catch (err) {
    return {
      status: 'error',
      missingPrerequisites: [],
      storyboard,
      srtPath,
      vttPath,
      errorMessage: (err as Error).message,
    };
  }
}
