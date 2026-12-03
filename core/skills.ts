import fs from "node:fs";
import path from "node:path";
import type { SkillInfo } from "./types.ts";

export function parseSkillFile(filePath: string, folderName: string): SkillInfo | null {
  if (!fs.existsSync(filePath)) return null;
  const raw = fs.readFileSync(filePath, "utf8");
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) {
    return {
      name: folderName,
      description: "",
      folder: `skills/${folderName}`,
      body: raw.trim(),
    };
  }

  const frontmatter = match[1];
  const body = match[2].trim();
  let name = folderName;
  let description = "";

  for (const line of frontmatter.split(/\r?\n/)) {
    const m = line.match(/^([a-zA-Z0-9_-]+):\s*(.*)$/);
    if (!m) continue;
    const key = m[1].trim().toLowerCase();
    const val = m[2].trim().replace(/^["']|["']$/g, "");
    if (key === "name" && val) name = val;
    if (key === "description") description = val;
  }

  return {
    name,
    description,
    folder: `skills/${folderName}`,
    body,
  };
}

export function loadSkills(workdir: string): SkillInfo[] {
  const skillsDir = path.join(workdir, "skills");
  if (!fs.existsSync(skillsDir)) return [];
  const skills: SkillInfo[] = [];
  for (const entry of fs.readdirSync(skillsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const skillMd = path.join(skillsDir, entry.name, "SKILL.md");
    const parsed = parseSkillFile(skillMd, entry.name);
    if (parsed) skills.push(parsed);
  }
  return skills.sort((a, b) => a.name.localeCompare(b.name));
}

export function formatSkillMessage(skill: SkillInfo, argsText: string): string {
  let body = skill.body;
  if (body.includes("$ARGUMENTS")) {
    body = body.replaceAll("$ARGUMENTS", argsText);
  } else if (argsText.trim()) {
    body = `${body}\n\nARGUMENTS: ${argsText.trim()}`;
  }
  return `Skill folder: ${skill.folder}\n\n${body}`;
}
