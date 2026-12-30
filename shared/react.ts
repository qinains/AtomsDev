import {compileTsx} from './tsx.js'

export const uiModules = {
  '@/components/ui/button':['Button'],
  '@/components/ui/card':['Card','CardHeader','CardTitle','CardDescription','CardContent','CardFooter'],
  '@/components/ui/input':['Input'],
  '@/components/ui/badge':['Badge'],
  '@/components/ui/tabs':['Tabs','TabsList','TabsTrigger','TabsContent'],
  'lucide-react':'Plus Minus Trash2 Check X Search ArrowRight Heart Star Settings Calendar Clock ChevronRight Menu Sun Moon'.split(' '),
}

export const compileApp = (source:string) => compileTsx(source,'src/App.tsx',uiModules)
