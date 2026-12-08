import 'react-native-gesture-handler';
import { BottomSheetModalProvider } from '@gorhom/bottom-sheet';
import { PortalHost } from '@gorhom/portal';
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { Platform, View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { ACCOUNT_MODE } from '../services/api/client';
import { AccountGate } from '../components/AccountGate';
import { AskPickiHost } from '../components/AskPickiHost';
import { CompareSheet } from '../components/CompareSheet';
import { LayoutPreviewProvider } from '../components/LayoutPreview';
import { ProductPhotoTransitionProvider, useTransitioningProduct } from '../components/design/ProductPhotoTransition';
import { TaskNotifications } from '../components/TaskNotifications';
import { PickMateProvider } from '../store/PickMateStore';
import { DesignProvider, useDesign } from '../theme';

function ShoppingRoutes() {
  const { colors, mode, reduceMotion } = useDesign();
  const transitioningProduct = useTransitioningProduct();
  return <BottomSheetModalProvider>
    <StatusBar style={mode === 'dark' ? 'light' : 'dark'} />
    <View style={{ flex: 1, overflow: 'hidden', backgroundColor: colors.background }}>
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.background },
        headerStyle: { backgroundColor: colors.surface }, headerTintColor: colors.textStrong,
        animation: reduceMotion ? 'none' : Platform.OS === 'ios' ? 'default' : 'fade' }}>
        <Stack.Screen name="(tabs)" />
        <Stack.Screen name="product/[id]" options={{ presentation: 'card',
          animation: reduceMotion || transitioningProduct ? 'none' : Platform.OS === 'android' ? 'slide_from_right' : 'default' }} />
        <Stack.Screen name="status" options={{ headerShown: true, title: 'API Status' }} />
      </Stack>
      <AskPickiHost />
      <CompareSheet />
      <TaskNotifications />
      {Platform.OS === 'android' && <PortalHost name='android-browse-sheets' />}
    </View>
  </BottomSheetModalProvider>;
}

export default function RootLayout() {
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <DesignProvider>
        <LayoutPreviewProvider enabled={!ACCOUNT_MODE}>
          <AccountGate>
            {(sessionId) => (
              <PickMateProvider accountSessionId={sessionId}>
                <ProductPhotoTransitionProvider><ShoppingRoutes /></ProductPhotoTransitionProvider>
              </PickMateProvider>
            )}
          </AccountGate>
        </LayoutPreviewProvider>
        </DesignProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
