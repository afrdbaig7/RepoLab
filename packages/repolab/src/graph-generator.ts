import { readFileSync, writeFileSync } from 'node:fs';
import { existsSync } from 'node:fs';
import path from 'node:path';
import {
  analyzeGitHubRepo,
  analyzeLocalDirectory,
  analyzeOpen,
  analyzeZipArchive,
} from './analyze.js';
import { renderStandaloneHtml } from './export.js';
import {
  exportGraphCsv,
  exportGraphGraphMl,
  exportGraphJson,
  RepoLabToolkit,
} from './graph-toolkit.js';
import { resolveViewerDistDir } from './server.js';
import type { OpenReport } from './types.js';

export interface FromSourceOptions {
  ref?: string;
  token?: string;
  githubApiBaseUrl?: string;
  maxFileBytes?: number;
  maxSourceFiles?: number;
}

export class GraphGenerator {
  readonly report: OpenReport;

  constructor(report: OpenReport) {
    this.report = report;
  }

  static async fromSource(
    source: string | Buffer,
    options: FromSourceOptions = {},
  ): Promise<GraphGenerator> {
    if (Buffer.isBuffer(source)) {
      const report = await analyzeZipArchive({
        zipBuffer: source,
        archiveName: 'archive.zip',
        maxFileBytes: options.maxFileBytes,
        maxSourceFiles: options.maxSourceFiles,
      });
      return new GraphGenerator(report);
    }

    const trimmed = source.trim();
    if (/^(https?:\/\/github\.com\/|github\.com\/)/i.test(trimmed)) {
      const res = await analyzeGitHubRepo({
        urlOrSlug: trimmed,
        ref: options.ref,
        token: options.token,
        apiBaseUrl: options.githubApiBaseUrl,
        maxFileBytes: options.maxFileBytes,
        maxSourceFiles: options.maxSourceFiles,
      });
      return new GraphGenerator(res.report);
    }

    const resolved = path.resolve(trimmed);
    if (resolved.toLowerCase().endsWith('.zip') && existsSync(resolved)) {
      const report = await analyzeZipArchive({
        zipBuffer: readFileSync(resolved),
        archiveName: path.basename(resolved),
        maxFileBytes: options.maxFileBytes,
        maxSourceFiles: options.maxSourceFiles,
      });
      return new GraphGenerator(report);
    }

    if (existsSync(path.join(resolved, '.git'))) {
      const report = analyzeOpen({
        repoPath: resolved,
        refName: options.ref ?? 'HEAD',
        maxFileBytes: options.maxFileBytes,
        maxSourceFiles: options.maxSourceFiles,
      });
      return new GraphGenerator(report);
    }

    const report = analyzeLocalDirectory({
      dirPath: resolved,
      maxFileBytes: options.maxFileBytes,
      maxSourceFiles: options.maxSourceFiles,
    });
    return new GraphGenerator(report);
  }

  toolkit(): RepoLabToolkit {
    return new RepoLabToolkit(this.report);
  }

  toJson(): string {
    return exportGraphJson(this.report);
  }

  toGraphml(): string {
    return exportGraphGraphMl(this.report);
  }

  toCsv(): { nodesCsv: string; edgesCsv: string } {
    return exportGraphCsv(this.report);
  }

  toHtml(viewerTemplateHtml?: string): string {
    if (viewerTemplateHtml) {
      return renderStandaloneHtml(this.report, viewerTemplateHtml);
    }
    const viewerDir = resolveViewerDistDir();
    const htmlPath = path.join(viewerDir, 'index.html');
    const tpl = readFileSync(htmlPath, 'utf8');
    return renderStandaloneHtml(this.report, tpl);
  }

  saveJson(outPath: string): void {
    writeFileSync(outPath, this.toJson(), 'utf8');
  }

  saveGraphml(outPath: string): void {
    writeFileSync(outPath, this.toGraphml(), 'utf8');
  }

  saveCsv(outDirOrPrefix: string): { nodesPath: string; edgesPath: string } {
    const { nodesCsv, edgesCsv } = this.toCsv();
    const base = outDirOrPrefix.replace(/\.csv$/i, '');
    const nodesPath = `${base}.nodes.csv`;
    const edgesPath = `${base}.edges.csv`;
    writeFileSync(nodesPath, nodesCsv, 'utf8');
    writeFileSync(edgesPath, edgesCsv, 'utf8');
    return { nodesPath, edgesPath };
  }

  saveHtml(outPath: string): void {
    writeFileSync(outPath, this.toHtml(), 'utf8');
  }
}
