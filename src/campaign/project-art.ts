import { PROJECTS, type ProjectId } from './content';

export const projectCaptions:Record<ProjectId,string> = {
  orbit:'Орбитальная группировка', mobile:'Мобильный комплекс', fusion:'Термоядерная станция',
  hub:'Воздушный хаб', elevator:'Космический лифт', rail:'Магистраль',
};

// Each layer belongs to one module, including projects built out of order.
const shapes: Record<ProjectId, string[]> = {
  orbit: [
    '<path d="M56 19h24l7 10-7 11H56L49 29Z"/><circle cx="68" cy="29" r="6"/>',
    '<path d="M60 41Q68 57 77 41Zm8 8v7m-6 0h12M68 19V9m-4 0h8"/>',
    '<path d="M49 29H8M87 29h41M9 16H43V42H9zM93 16h34v26H93zM20 16v26m12 0V16m72 0v26m12 0V16M9 29h34m50 0h34"/>',
  ],
  mobile: [
    '<rect x="14" y="41" width="108" height="18" rx="9"/><circle cx="27" cy="50" r="5"/><circle cx="45" cy="50" r="5"/><circle cx="91" cy="50" r="5"/><circle cx="109" cy="50" r="5"/>',
    '<path d="M25 42V20l18 6V16l22 10V16l20 9v17zM32 33h14m6 0h14m5 0h8M32 21V10h7v14"/>',
    '<path d="M85 42V24h21l12 11v7zm9-15v8h17M19 42V30h6M92 24V10h6v14"/>',
  ],
  fusion: [
    '<path d="M15 54h106l-8-10H23Z"/><ellipse cx="68" cy="40" rx="44" ry="12"/>',
    '<rect x="24" y="24" width="88" height="16" rx="7"/><path d="M35 23v18m10-18v18m46-18v18m10-18v18"/>',
    '<path d="M47 48V18Q68 0 89 18V48M58 48V20h20v28M21 21H9v22M115 21h12v22"/><circle cx="68" cy="33" r="8"/>',
  ],
  hub: [
    '<path d="M6 38 51 24l16-10 18 10 45 14-58 6Z"/><path d="m6 38 9 10 53 5 53-5 9-10-62 6Z"/>',
    '<path d="M50 33V17H42V9h30v8h-8v13Z"/><path d="M57 9V3m-12 9h23M79 32l12-5 12 4-13 5Z"/>',
    '<rect x="12" y="31" width="22" height="11" rx="5"/><rect x="102" y="31" width="22" height="11" rx="5"/><path d="M19 34v5m8-5v5m83-5v5m7-5v5"/>',
  ],
  elevator: [
    '<path d="M20 57 38 47h60l18 10Z M38 46V33h13v13m34 0V33h13v13"/>',
    '<path d="M47 47 64 16h8l17 31H78L68 25 58 47Z"/>',
    '<path d="M62 50V5h12v45M68 6v43M56 28h24v7H56Z"/>',
    '<path d="M41 8h54v8H41Zm8 0v8m10-8v8m18-8v8m10-8v8M68 8V1"/>',
  ],
  rail: [
    '<path d="M5 48h126v6H5ZM16 48v10m20-10v10m21-10v10m22-10v10m22-10v10m20-10v10"/>',
    '<path d="M18 45V10h100v35M18 15h100M44 15l12 10 12-10"/>',
    '<path d="M9 44V28h79l12-5h10l17 16v5ZM28 28v16m24-16v16m24-16v16m16-13h26M16 35h5m14 0h9m15 0h9"/>',
  ],
};

export function projectLayers(id:ProjectId, installed:readonly number[]) {
  return shapes[id].map((part,i)=>`<g data-installed="${installed.includes(i)}">${part}</g>`).join('');
}

export function projectArt(id:ProjectId, installed:readonly number[]) {
  return `<svg class="project-art" viewBox="0 0 136 64" role="img" aria-label="${PROJECTS[id][0]} · модулей ${installed.length}">
    <path d="M4 58H132M68 2V60" stroke="#92a6aa" stroke-dasharray="2 3"/>
    ${projectLayers(id,installed)}</svg>`;
}
