/**
 * "Tools" menu in the nav bar (desktop, ≥ 768 px): Base UI NavigationMenu (ui/navigation-menu). Hover (short
 * delay so it does not open in passing), click, keyboard (Enter, Space, Down arrow, Escape which returns focus to
 * the button). On a tool page, the button carries the current-section acid dot and the link `aria-current`.
 * The panel is only rendered when opened: the indexable link to each tool is in the footer.
 */
import { NavigationMenu, NavigationMenuContent, NavigationMenuItem, NavigationMenuLink, NavigationMenuList, NavigationMenuTrigger } from "../ui/navigation-menu.tsx";
import { TOOLS } from "../landing/content.ts";

export default function ToolsMenu({ current }: { current?: string }) {
  const here = TOOLS.some((t) => t.href === current);
  return (
    <NavigationMenu render={<div />} align="end" delay={80} closeDelay={120}>
      <NavigationMenuList>
        <NavigationMenuItem>
          <NavigationMenuTrigger aria-current={here ? "true" : undefined}>Tools</NavigationMenuTrigger>
          <NavigationMenuContent>
            <ul className="grid w-[320px]">
              {TOOLS.map((t) => (
                <li key={t.href}>
                  <NavigationMenuLink href={t.href} active={t.href === current} aria-current={t.href === current ? "page" : undefined} closeOnClick>
                    {/* same visual grammar as the logo: one dot per tool, acid for the current page */}
                    <span aria-hidden="true" className={`mt-[7px] size-1.5 shrink-0 rounded-full ${t.href === current ? "bg-acid" : "bg-foreground/45"}`} />
                    <span className="grid gap-1">
                      <span className="text-[15px] leading-5 font-medium [font-stretch:112%] tracking-[-0.01em]">{t.label}</span>
                      <span className="text-[13px] leading-[18px] text-muted-foreground">{t.text}</span>
                    </span>
                  </NavigationMenuLink>
                </li>
              ))}
            </ul>
          </NavigationMenuContent>
        </NavigationMenuItem>
      </NavigationMenuList>
    </NavigationMenu>
  );
}
