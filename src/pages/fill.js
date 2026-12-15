// Replaces {{TOKEN}} placeholders in a manialink XML template.
export function fill(template, vars) {
  let out = template;
  for (const [key, value] of Object.entries(vars)) {
    out = out.split('{{' + key + '}}').join(String(value));
  }
  return out;
}
