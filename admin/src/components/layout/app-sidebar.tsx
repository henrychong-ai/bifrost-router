import { type MouseEvent, useRef } from 'react';
import { Link, useLocation } from 'react-router';
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from '@/components/ui/sidebar';
import { analyticsItems, navigationItems, PAGE_REGION_ID, resourceItems } from './nav-items';

export function AppSidebar() {
  const location = useLocation();
  const { isMobile, setOpenMobile } = useSidebar();
  const pageChosen = useRef(false);

  /**
   * On a phone the menu covers the page, so choosing one closes it, the open one
   * included. Not for a click that opens another tab: this page stays.
   */
  const choosePage = (event: MouseEvent) => {
    if (!isMobile || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    pageChosen.current = true;
    setOpenMobile(false);
  };

  /**
   * Then the focus goes to the page; closed in any other way, back to the menu's
   * button, which Radix does not know: it would leave the focus to the body.
   */
  const moveFocus = (event: Event) => {
    event.preventDefault();
    const target = pageChosen.current
      ? document.getElementById(PAGE_REGION_ID)
      : document.querySelector<HTMLElement>('[data-slot="sidebar-trigger"]');
    pageChosen.current = false;
    target?.focus();
  };

  const isActive = (href: string) => {
    if (href === '/') {
      return location.pathname === '/';
    }
    return location.pathname.startsWith(href);
  };

  return (
    <Sidebar onCloseAutoFocus={moveFocus}>
      <SidebarHeader className="border-b border-sidebar-border px-6 py-4">
        <div className="flex items-center gap-3">
          <img
            src="https://assets.example.com/bifrost/bifrost-icon-64.png"
            alt="Bifrost"
            className="h-10 w-10 rounded-lg"
          />
          <div className="flex flex-col">
            <span className="font-inter font-semibold text-white">Bifrost</span>
            <span className="text-tiny text-sidebar-foreground/60">Analytics Dashboard</span>
          </div>
        </div>
      </SidebarHeader>

      <SidebarContent className="px-2">
        <SidebarGroup>
          <SidebarGroupLabel className="text-sidebar-foreground/50 font-inter uppercase text-tiny tracking-wider">
            Navigation
          </SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              {navigationItems.map(item => (
                <SidebarMenuItem key={item.href}>
                  <SidebarMenuButton
                    asChild
                    isActive={isActive(item.href)}
                    className="font-inter transition-all duration-200"
                  >
                    <Link to={item.href} onClick={choosePage}>
                      <item.icon className="h-4 w-4" />
                      <span>{item.title}</span>
                    </Link>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              ))}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>

        <SidebarGroup>
          <SidebarGroupLabel className="text-sidebar-foreground/50 font-inter uppercase text-tiny tracking-wider">
            Analytics
          </SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              {analyticsItems.map(item => (
                <SidebarMenuItem key={item.href}>
                  <SidebarMenuButton
                    asChild
                    isActive={isActive(item.href)}
                    className="font-inter transition-all duration-200"
                  >
                    <Link to={item.href} onClick={choosePage}>
                      <item.icon className="h-4 w-4" />
                      <span>{item.title}</span>
                    </Link>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              ))}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
        {/* Resources — pinned to bottom of sidebar content */}
        <SidebarGroup className="mt-auto">
          <SidebarGroupLabel className="text-sidebar-foreground/50 font-inter uppercase text-tiny tracking-wider">
            Resources
          </SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              {resourceItems.map(item => (
                <SidebarMenuItem key={item.href}>
                  <SidebarMenuButton
                    asChild
                    isActive={isActive(item.href)}
                    className="font-inter transition-all duration-200"
                  >
                    <Link to={item.href} onClick={choosePage}>
                      <item.icon className="h-4 w-4" />
                      <span>{item.title}</span>
                    </Link>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              ))}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>

      <SidebarFooter className="border-t border-sidebar-border px-6 py-4">
        {/* Gold accent bar */}
        <div className="h-1 w-full rounded-full gradient-accent-bar mb-3" />
        <Link
          to="/changelog"
          onClick={choosePage}
          className="font-inter text-tiny text-sidebar-foreground/50 transition-colors hover:text-sidebar-foreground/80"
        >
          Bifrost v{__APP_VERSION__}
        </Link>
      </SidebarFooter>
    </Sidebar>
  );
}
