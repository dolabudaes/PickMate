import { Tabs } from 'expo-router';
import { Platform, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useResponsiveLayout } from '../../components/responsive';
import { cartUnits, primaryNavigationItems, webNavigationItems } from '../../lib/navigation';
import { usePickMate } from '../../store/PickMateStore';
import { useDesign } from '../../theme';
import { Icon } from '../../components/design/Icon';

export default function TabsLayout() {
  const layout = useResponsiveLayout();
  const { cart } = usePickMate();
  const units = cartUnits(cart);
  const { colors, reduceMotion } = useDesign();
  const insets = useSafeAreaInsets();
  const bottomInset = layout.isDesktop ? 0 : insets.bottom;
  const native = Platform.OS !== 'web';
  const tabBody = native ? 52 : 61;
  return (
    <Tabs
      initialRouteName='index'
      backBehavior='history'
      screenOptions={{
        headerShown: false,
        animation: reduceMotion || Platform.OS === 'web' ? 'none' : 'fade',
        tabBarHideOnKeyboard: true,
        tabBarActiveTintColor: colors.brandInk,
        tabBarInactiveTintColor: colors.textSecondary,
        tabBarStyle: {
          backgroundColor: colors.surface,
          borderTopColor: colors.border,
          borderTopWidth: StyleSheet.hairlineWidth,
          height: layout.isDesktop ? 0 : tabBody + bottomInset,
          paddingTop: native ? 3 : 6,
          paddingBottom: bottomInset,
          width: '100%',
          alignSelf: 'stretch',
          borderTopLeftRadius: 0,
          borderTopRightRadius: 0,
          display: layout.isDesktop ? 'none' : 'flex',
          position: 'relative',
          elevation: 0,
        },
        tabBarItemStyle: {
          paddingTop: 0,
          paddingBottom: 0,
        },
        tabBarLabelStyle: {
          fontSize: 11,
          fontWeight: '600',
          lineHeight: 14,
          marginTop: native ? 0 : 2,
        },
      }}
    >
      {(native ? primaryNavigationItems : webNavigationItems).map((item) => (
        <Tabs.Screen
          key={item.screen}
          name={item.screen}
          options={{
            title: item.label,
            tabBarAccessibilityLabel: item.screen === 'cart' && units ? `Cart, ${units} items` : item.label,
            tabBarBadge: item.screen === 'cart' && units ? units : undefined,
            tabBarBadgeStyle: { backgroundColor: colors.brand, color: colors.brandContrast, fontSize: 10 },
            tabBarIcon: ({ color, focused }) => native ? (
              <View style={[styles.icon, item.screen === 'ai' && focused && { backgroundColor: colors.brandSoft }]}>
                <Icon name={item.icon} selected={focused} size={item.screen === 'ai' ? 26 : 22} color={color} />
              </View>
            ) : <Icon name={item.icon} selected={focused} color={color} size={21} />,
          }}
        />
      ))}
      <Tabs.Screen name='tasks' options={{ href: null }} />
      <Tabs.Screen name='picki' options={{ href: null }} />
      <Tabs.Screen name='my-stuff' options={{ href: null, ...(native && { tabBarStyle: { display: 'none' } }) }} />
      <Tabs.Screen name='saved' options={{ href: null }} />
      {native && <Tabs.Screen name='profile' options={{ href: null, tabBarStyle: { display: 'none' } }} />}
    </Tabs>
  );
}

const styles = StyleSheet.create({
  icon: { width: 40, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
});
