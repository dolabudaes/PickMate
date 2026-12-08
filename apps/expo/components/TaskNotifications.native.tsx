import AsyncStorage from '@react-native-async-storage/async-storage';
import Constants from 'expo-constants';
import * as Device from 'expo-device';
import * as Notifications from 'expo-notifications';
import { router, useRootNavigationState } from 'expo-router';
import { useEffect, useRef } from 'react';
import { AppState, Platform } from 'react-native';
import { onNotificationTaskCreated, taskNotificationTarget } from '../lib/notificationIntent';
import { ACCOUNT_MODE } from '../services/api/client';
import { usePickMate } from '../store/PickMateStore';

const channelId = 'shopping-tasks';

export function TaskNotifications() {
  const { agentApi } = usePickMate();
  const navigation = useRootNavigationState();
  const lastNotice = useRef<string>();
  const projectId = Constants.easConfig?.projectId ?? Constants.expoConfig?.extra?.eas?.projectId;

  useEffect(() => {
    if (!ACCOUNT_MODE || !Device.isDevice || typeof projectId !== 'string' || !projectId) return;
    let active = true;
    let busy = false;
    let syncAgain = false;
    let promptWanted = false;
    const promptKey = `pickmate.push-prompt.${projectId}`;
    async function sync(prompt = false) {
      promptWanted ||= prompt;
      if (busy) { syncAgain = true; return; }
      busy = true;
      try {
        if (!(await agentApi.pushAvailability()).available || !active) return;
        if (Platform.OS === 'android') await Notifications.setNotificationChannelAsync(channelId, {
          name: 'Shopping tasks', importance: Notifications.AndroidImportance.DEFAULT,
        });
        let permissions = await Notifications.getPermissionsAsync();
        if (promptWanted && !permissions.granted && permissions.canAskAgain && active && !await AsyncStorage.getItem(promptKey)) {
          await AsyncStorage.setItem(promptKey, 'asked');
          if (active) permissions = await Notifications.requestPermissionsAsync();
        }
        promptWanted = false;
        const permitted = permissions.granted || permissions.ios?.status === Notifications.IosAuthorizationStatus.PROVISIONAL;
        if (!active) return;
        if (!permitted) { await agentApi.unregisterPushDevice(); return; }
        const { data } = await Notifications.getExpoPushTokenAsync({ projectId });
        if (active) await agentApi.registerPushDevice(data);
      } catch {
        // In-app notices remain available. Recheck after a foreground or token change.
      } finally {
        busy = false;
        if (active && syncAgain) { syncAgain = false; void sync(); }
      }
    }
    const unsubscribe = onNotificationTaskCreated(() => { void sync(true); });
    const foreground = AppState.addEventListener('change', (state) => { if (state === 'active') void sync(); });
    const token = Notifications.addPushTokenListener(() => { void sync(); });
    Notifications.setNotificationHandler({ handleNotification: async () => ({ shouldShowAlert: true, shouldSetBadge: false, shouldPlaySound: false }) });
    void sync();
    return () => { active = false; unsubscribe(); foreground.remove(); token.remove(); Notifications.setNotificationHandler(null); };
  }, [agentApi, projectId]);

  useEffect(() => {
    if (!ACCOUNT_MODE || !navigation?.key) return;
    let active = true;
    const open = async (response: Notifications.NotificationResponse | null) => {
      if (!active || response?.actionIdentifier !== Notifications.DEFAULT_ACTION_IDENTIFIER) return;
      const target = taskNotificationTarget(response.notification.request.content.data);
      if (!target || lastNotice.current === target.noticeId) return;
      lastNotice.current = target.noticeId;
      try {
        await agentApi.agentTask(target.taskId);
        if (!active) return;
        router.push({ pathname: '/ai', params: { view: 'tasks', taskId: target.taskId } });
        void agentApi.readAgentNotification(target.noticeId).catch(() => undefined);
      } catch {
        if (active) router.push({ pathname: '/ai', params: { view: 'activity' } });
      } finally {
        if (active) void Notifications.clearLastNotificationResponseAsync().catch(() => undefined);
      }
    };
    const subscription = Notifications.addNotificationResponseReceivedListener((response) => { void open(response); });
    void Notifications.getLastNotificationResponseAsync().then(open).catch(() => undefined);
    return () => { active = false; subscription.remove(); };
  }, [agentApi, navigation?.key]);

  return null;
}
