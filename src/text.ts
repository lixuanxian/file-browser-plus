import * as vscode from 'vscode';

export function t(english: string, chinese: string): string {
  return /^zh\b/i.test(vscode.env.language) ? chinese : english;
}
