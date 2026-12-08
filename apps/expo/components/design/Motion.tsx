import * as Haptics from 'expo-haptics';
import { forwardRef, useCallback, useEffect, useRef, useState, type ElementRef, type ReactNode } from 'react';
import {
  Animated, Easing, LayoutAnimation, Platform, Pressable,
  type PressableProps, type StyleProp, type ViewStyle,
} from 'react-native';
import { useDesign } from '../../theme';

export const motion = {
  micro: 130,
  component: 220,
  page: 290,
  offset: 8,
  easing: Easing.out(Easing.cubic),
  spring: { damping: 24, stiffness: 270, mass: 0.9 },
};

const native = Platform.OS !== 'web';

export function Reveal({ children, style, phase = 'component', playKey }: {
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
  phase?: 'page' | 'component';
  playKey?: string | number | boolean;
}) {
  const { reduceMotion } = useDesign();
  const progress = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    progress.setValue(reduceMotion ? 1 : 0);
    if (reduceMotion) return;
    const animation = Animated.timing(progress, {
      toValue: 1, duration: motion[phase], easing: motion.easing, useNativeDriver: native,
    });
    animation.start();
    return () => animation.stop();
  }, [phase, playKey, progress, reduceMotion]);
  return (
    <Animated.View style={[style, {
      opacity: reduceMotion ? 1 : progress.interpolate({ inputRange: [0, 1], outputRange: [0.7, 1] }),
      transform: [{ translateY: reduceMotion ? 0 : progress.interpolate({ inputRange: [0, 1], outputRange: [motion.offset, 0] }) }],
    }]}>{children}</Animated.View>
  );
}

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

export const MotionPressable = forwardRef<ElementRef<typeof Pressable>, PressableProps>(function MotionPressable(
  { style, onPressIn, onPressOut, ...props }, ref,
) {
  const { reduceMotion } = useDesign();
  const [pressed, setPressed] = useState(false);
  const scale = useRef(new Animated.Value(1)).current;
  const press = (value: number) => {
    if (reduceMotion) return;
    Animated.timing(scale, { toValue: value, duration: motion.micro, easing: motion.easing, useNativeDriver: native }).start();
  };
  const state = { pressed, hovered: false, focused: false };
  return <AnimatedPressable ref={ref} {...props} onPressIn={(event) => { setPressed(true); press(0.982); onPressIn?.(event); }}
    onPressOut={(event) => { setPressed(false); press(1); onPressOut?.(event); }}
    style={[typeof style === 'function' ? style(state) : style, !reduceMotion && { transform: [{ scale }] }]} />;
});

export function useMotionLayout() {
  const { reduceMotion } = useDesign();
  return useCallback(() => {
    if (reduceMotion || !native) return;
    LayoutAnimation.configureNext(LayoutAnimation.create(motion.component, 'easeInEaseOut', 'opacity'));
  }, [reduceMotion]);
}

export function acknowledgeAction() {
  if (native) void Haptics.selectionAsync().catch(() => undefined);
}
