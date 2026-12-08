import { Redirect, useLocalSearchParams } from 'expo-router';

export default function LegacyCartRoute() {
  const params = useLocalSearchParams();
  return <Redirect href={{ pathname: '/cart', params }} />;
}
