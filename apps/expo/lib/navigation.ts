export const primaryNavigationItems = [
  { href: '/', screen: 'index', label: 'Home', icon: 'home' },
  { href: '/explore', screen: 'explore', label: 'Explore', icon: 'explore' },
  { href: '/ai', screen: 'ai', label: 'AI', icon: 'picki' },
  { href: '/cart', screen: 'cart', label: 'Cart', icon: 'cart' },
] as const;

export const webNavigationItems = [
  ...primaryNavigationItems,
  { href: '/profile', screen: 'profile', label: 'Profile', icon: 'person-circle-outline' },
] as const;

export type AiView = 'chat' | 'tasks' | 'activity';

export function aiView(value: string | string[] | undefined): AiView {
  const route = Array.isArray(value) ? value[0] : value;
  if (route === 'workspace' || route === 'tasks') return 'tasks';
  if (route === 'activity' || route === 'updates') return 'activity';
  return 'chat';
}

export function cartUnits(items: readonly object[]) {
  return items.reduce((count, item) => count + ('quantity' in item && typeof item.quantity === 'number' ? item.quantity : 1), 0);
}

export type ResponsiveLayout = {
  width: number;
  height: number;
  isMobile: boolean;
  isNarrowPhone: boolean;
  isTablet: boolean;
  isDesktop: boolean;
  isWideDesktop: boolean;
  mode: 'mobile' | 'tablet' | 'desktop' | 'wideDesktop';
  contentWidth: number;
  pageWidth: number;
  maxWidth: number | undefined;
  columns: number;
  productGridColumns: number;
  horizontalPadding: number;
  columnGap: number;
  rowGap: number;
  tabBarHeight: number;
  pickiPresentation: 'drawer' | 'bottomSheet';
};

export function responsiveLayoutForSize(width: number, height: number): ResponsiveLayout {
  const isTablet = width >= 768 && width < 1024;
  const isDesktop = width >= 1024;
  const isWideDesktop = width >= 1680;
  const isMobile = width < 768;
  const isNarrowPhone = width <= 430;
  const horizontalPadding = isNarrowPhone ? 14 : isMobile ? 16 : isTablet ? 24 : width >= 1680 ? 32 : 24;
  const maxWidth = width >= 2200 ? 2040 : undefined;
  const pageWidth = isDesktop ? Math.min(width, maxWidth ?? width) : width;
  const contentWidth = Math.max(0, pageWidth - horizontalPadding * 2);
  const columns = isMobile
    ? width < 360 ? 1 : 2
    : isTablet
      ? 3
      : contentWidth >= 1360
        ? 5
        : contentWidth >= 1060
          ? 4
          : 3;
  const columnGap = isMobile ? 8 : isTablet ? 16 : 18;

  return {
    width,
    height,
    isMobile,
    isNarrowPhone,
    isTablet,
    isDesktop,
    isWideDesktop,
    mode: isWideDesktop ? 'wideDesktop' : isDesktop ? 'desktop' : isTablet ? 'tablet' : 'mobile',
    contentWidth,
    pageWidth,
    maxWidth,
    columns,
    productGridColumns: columns,
    horizontalPadding,
    columnGap,
    rowGap: isMobile ? 12 : isTablet ? 18 : 20,
    tabBarHeight: isDesktop ? 0 : 92,
    pickiPresentation: isDesktop ? 'drawer' : 'bottomSheet',
  };
}

export function mobileUtilityActions(cartCount: number) {
  return [
    { id: 'search', href: '/explore', accessibilityLabel: 'Search products' },
    { id: 'cart', href: '/cart', accessibilityLabel: `Open cart with ${cartCount} products` },
  ] as const;
}

export function conversationHistorySurface(
  platform: string,
  isDesktop: boolean,
): 'rail' | 'inline' | 'modal' {
  if (isDesktop) return 'rail';
  return platform === 'web' ? 'inline' : 'modal';
}

export function relatedChatsSurface(isMobile: boolean): 'inline' | 'modal' {
  return isMobile ? 'inline' : 'modal';
}

const DEMO_SELECTED_PRODUCT_IDS = ['B0BGNG1294', 'B0199HAOAU'] as const;

export function demoInitialSelectedProductIds(): string[] {
  return [...DEMO_SELECTED_PRODUCT_IDS];
}
