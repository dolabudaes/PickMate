import { Link, router, useFocusEffect, useLocalSearchParams, usePathname } from 'expo-router';
import { useCallback, useMemo, useState, type ReactNode } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { aiView, cartUnits, webNavigationItems } from '../lib/navigation';
import { usePickMate } from '../store/PickMateStore';
import { useDesign, type DesignColors } from '../theme';
import { useAccountControls } from './AccountGate';
import { CartNotice } from './CartNotice';
import { Icon, PickMateWordmark } from './design/Icon';
import { MotionPressable } from './design/Motion';
import { useResponsiveLayout } from './responsive';

const aiSections = [
  { view: 'chat', label: 'Chat', icon: 'chatbubble-outline' },
  { view: 'tasks', label: 'My Tasks', icon: 'list-outline' },
  { view: 'activity', label: 'Updates', icon: 'updates' },
] as const;

export function AppScreen({ children, padded = true }: { children: ReactNode; padded?: boolean }) {
  const layout = useResponsiveLayout();
  const { cart } = usePickMate();
  const { colors } = useDesign();
  const s = useMemo(() => shellStyles(colors), [colors]);
  const pathname = usePathname();
  const native = Platform.OS !== 'web';
  const nativePicki = pathname === '/ai' && native;
  const productDetail = native && pathname.startsWith('/product/');
  const accountPage = native && (pathname === '/profile' || pathname === '/my-stuff');
  const current = pathname.startsWith('/product/') ? '/explore' : pathname === '/my-stuff' ? '/profile' : pathname;
  const units = cartUnits(cart);
  return <SafeAreaView edges={accountPage ? ['top', 'left', 'right', 'bottom'] : ['top', 'left', 'right']} style={[s.safe, native && s.nativeSafe]}>
    {!nativePicki && !accountPage && !productDetail && <View style={[s.header, native && s.nativeHeader]}>
      <View style={s.headerContent}>
        <Link href='/' asChild>
          <Pressable accessibilityLabel='PickMate Home' style={s.brand}>
            <PickMateWordmark />
          </Pressable>
        </Link>
        {!native && layout.isDesktop && <View style={s.navigation}>
          {webNavigationItems.map((item) => {
            const active = item.href === current;
            const showCount = item.screen === 'cart' && units > 0;
            return <Link key={item.href} href={item.href} asChild>
              <Pressable accessibilityLabel={showCount ? `Cart, ${units} items` : item.label} accessibilityState={{ selected: active }}
                style={StyleSheet.flatten([s.navLink, active && s.navActive])}>
                <Text style={[s.navText, active && s.activeText]}>{item.label}</Text>
                {showCount && <Text style={s.navCount}>{units}</Text>}
              </Pressable>
            </Link>;
          })}
        </View>}
        <View style={s.tools}>
          {!native && <Link href='/explore' asChild>
            <Pressable accessibilityLabel='Search products' style={s.icon}>
              <Icon name='search' size={22} color={colors.textStrong} />
            </Pressable>
          </Link>}
          {(!native || pathname === '/') && <UpdatesLink showCount={pathname === '/'} />}
          {native && <AccountShortcut />}
        </View>
      </View>
    </View>}
    {pathname === '/ai' && !nativePicki && <AiNavigation />}
    <View style={[s.shell, native && !accountPage && !nativePicki && s.shoppingBody, padded && { paddingHorizontal: layout.horizontalPadding }]}>{children}</View>
    <CartNotice />
  </SafeAreaView>;
}

export function AccountShortcut() {
  const account = useAccountControls();
  const { colors } = useDesign();
  const s = useMemo(() => shellStyles(colors), [colors]);
  const initial = account?.username.trim().charAt(0).toLocaleUpperCase();
  return <MotionPressable accessibilityRole='button' accessibilityLabel='Your account' style={s.icon}
    onPress={() => router.push('/profile')}>
    <View style={s.avatar}>
      {initial ? <Text style={s.avatarInitial}>{initial}</Text> : <Icon name='account' size={16} color={colors.brandInk} />}
    </View>
  </MotionPressable>;
}

function UpdatesLink({ showCount }: { showCount: boolean }) {
  const { agentApi } = usePickMate();
  const { colors } = useDesign();
  const s = useMemo(() => shellStyles(colors), [colors]);
  const [count, setCount] = useState(0);
  useFocusEffect(useCallback(() => {
    if (!showCount) return;
    let live = true;
    const refresh = async () => {
      try {
        const settings = await agentApi.getNotificationSettings();
        const data = settings.show_unread_update_badges ? await agentApi.agentHome() : null;
        if (live) setCount(data?.notifications.filter((notice) => !notice.read_at).length ?? 0);
      } catch {
        if (live) setCount(0);
      }
    };
    void refresh();
    const timer = setInterval(() => void refresh(), 30000);
    return () => { live = false; clearInterval(timer); };
  }, [agentApi, showCount]));
  return <Link href={{ pathname: '/ai', params: { view: 'updates' } }} asChild>
    <Pressable accessibilityLabel={count ? `Shopping updates, ${count} unread` : 'Shopping updates'} style={s.icon}>
      <Icon name='updates' size={22} color={colors.textStrong} />
      {showCount && count > 0 && <View style={s.unread} />}
    </Pressable>
  </Link>;
}

function AiNavigation() {
  const { colors } = useDesign();
  const s = useMemo(() => shellStyles(colors), [colors]);
  const { view, module, taskId, create } = useLocalSearchParams<{ view?: string; module?: string; taskId?: string; create?: string }>();
  const selected = aiView(view);
  return <View style={s.aiRail}>
    <View accessibilityRole='tablist' accessibilityLabel='Picki' style={s.aiNav}>
      {aiSections.map((item) => {
        const active = selected === item.view;
        return <MotionPressable key={item.view} accessibilityRole='tab' accessibilityLabel={item.label} accessibilityState={{ selected: active }}
          onPress={() => { if (!active || (item.view === 'tasks' && (module || taskId || create))) router.replace({ pathname: '/ai', params: { view: item.view } }); }}
          style={[s.aiLink, active && s.aiActive]}>
          <Icon name={item.icon} size={17} selected={active} color={active ? colors.brandInk : colors.textSecondary} />
          <Text style={[s.navText, active && s.activeText]}>{item.label}</Text>
        </MotionPressable>;
      })}
    </View>
  </View>;
}

function shellStyles(colors: DesignColors) {
  return StyleSheet.create({
    safe: { flex: 1, minHeight: 0, backgroundColor: colors.background }, shell: { flex: 1, minWidth: 0, minHeight: 0 },
    nativeSafe: { backgroundColor: colors.surface },
    shoppingBody: { backgroundColor: colors.background },
    header: { backgroundColor: colors.surface, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
    nativeHeader: { borderBottomWidth: 0 },
    headerContent: { alignSelf: 'center', width: '100%', maxWidth: 1440, minHeight: 57, paddingHorizontal: 18,
      flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
    brand: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44 },
    navigation: { flexDirection: 'row', alignItems: 'center', gap: 14 },
    navLink: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 15, minHeight: 43, borderRadius: 9 },
    navActive: { backgroundColor: colors.brandSoft },
    navText: { fontSize: 15, color: colors.textSecondary, fontWeight: '600' },
    activeText: { color: colors.brandInk, fontWeight: '700' }, navCount: { color: colors.brandInk, fontSize: 12, fontWeight: '700' },
    tools: { flexDirection: 'row', alignItems: 'center', gap: 3 },
    icon: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
    avatar: { width: 32, height: 32, borderRadius: 16, backgroundColor: colors.brandSoft, alignItems: 'center', justifyContent: 'center' },
    avatarInitial: { color: colors.brandInk, fontSize: 14, fontWeight: '700' },
    unread: { position: 'absolute', top: 9, right: 10, width: 8, height: 8, borderRadius: 4, backgroundColor: colors.brand },
    aiRail: { backgroundColor: colors.surface, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
    aiNav: { flexDirection: 'row', alignSelf: 'center', justifyContent: 'center', gap: 6, maxWidth: '100%', paddingHorizontal: 12 },
    aiLink: { minHeight: 46, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6,
      paddingHorizontal: 15, borderBottomWidth: 2, borderBottomColor: 'transparent' },
    aiActive: { borderBottomColor: colors.brand },
  });
}
