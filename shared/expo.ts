import {compileTsx} from './tsx.js'

export const nativeExports = ('View Text Pressable TextInput ScrollView FlatList StyleSheet Switch Image SafeAreaView '+
  'TouchableOpacity TouchableHighlight TouchableWithoutFeedback Button SectionList ActivityIndicator Modal '+
  'KeyboardAvoidingView Animated Easing Dimensions Platform useWindowDimensions StatusBar Keyboard PixelRatio RefreshControl').split(' ')

export const compileScreen = (source:string) => compileTsx(source,'app/index.tsx',{'react-native':nativeExports})
