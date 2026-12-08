import { Redirect, useLocalSearchParams } from 'expo-router';

export default function LegacyTasksRoute() {
  const params = useLocalSearchParams();
  const view = params.view === 'updates' || params.view === 'activity' ? 'updates' : 'tasks';
  return <Redirect href={{ pathname: '/ai', params: { ...params, view } }} />;
}
