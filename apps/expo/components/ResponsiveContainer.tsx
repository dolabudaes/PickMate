import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { useResponsiveLayout } from './responsive';

export function ResponsiveContainer({ children, maxWidth, fill = false, style }: {
  children: React.ReactNode; maxWidth?: number; fill?: boolean; style?: StyleProp<ViewStyle>;
}) {
  const layout = useResponsiveLayout();
  return (
    <View
      style={StyleSheet.flatten([
        styles.container,
        fill && styles.fill,
        {
          maxWidth: maxWidth ?? layout.maxWidth,
          paddingHorizontal: layout.horizontalPadding,
        },
        style,
      ])}
    >
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    width: '100%',
    alignSelf: 'center',
  },
  fill: {
    flex: 1,
  },
});
