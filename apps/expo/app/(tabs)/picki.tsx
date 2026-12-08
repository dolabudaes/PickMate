import { Redirect, useLocalSearchParams } from 'expo-router';

export default function LegacyPickiRoute() {
  const params = useLocalSearchParams();
  return <Redirect href={{ pathname: '/ai', params: { ...params, view: 'chat' } }} />;
}
