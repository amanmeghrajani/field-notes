import React from 'react'
import { View, StyleSheet } from 'react-native'

function Pine({
  right,
  bottom,
  height,
  color,
}: {
  right: number
  bottom: number
  height: number
  color: string
}) {
  return (
    <View
      style={{
        position: 'absolute',
        right,
        bottom,
        height,
        width: height * 0.45,
        alignItems: 'center',
      }}
    >
      <View
        style={{
          height,
          width: height / 22,
          backgroundColor: color,
          position: 'absolute',
          bottom: 0,
        }}
      />
      {[0.27, 0.37, 0.48].map((width, i) => (
        <View
          key={i}
          style={{
            position: 'absolute',
            top: i * height * 0.2,
            width: 0,
            height: 0,
            borderLeftWidth: height * width * 0.5,
            borderRightWidth: height * width * 0.5,
            borderBottomWidth: height * 0.46,
            borderLeftColor: 'transparent',
            borderRightColor: 'transparent',
            borderBottomColor: color,
          }}
        />
      ))}
    </View>
  )
}

// Native shapes keep the illustration available without a network connection.
export function Scenery() {
  return (
    <View
      accessible={false}
      pointerEvents="none"
      style={{ ...StyleSheet.absoluteFill, overflow: 'hidden' }}
    >
      <View
        style={{
          position: 'absolute',
          right: 53,
          top: 15,
          width: 48,
          height: 48,
          borderRadius: 40,
          backgroundColor: '#f5aa50',
        }}
      />
      {[
        [100, 19, 43],
        [22, 36, 27],
        [137, 44, 26],
        [83, 29, 31],
      ].map(([right, top, width]) => (
        <View
          key={top}
          style={{
            position: 'absolute',
            right,
            top,
            width,
            height: 2,
            borderRadius: 1,
            backgroundColor: '#fff2d6',
          }}
        />
      ))}
      {(
        [
          [-54, -110, 291, 179, '#94b19a', -24],
          [22, -133, 250, 180, '#648f7a', 21],
          [-77, -136, 315, 195, '#346b5d', -19],
          [71, -149, 369, 177, '#326755', 9],
          [-28, -136, 252, 165, '#193f38', -14],
        ] as const
      ).map(([right, bottom, width, height, backgroundColor, angle]) => (
        <View
          key={right}
          style={{
            position: 'absolute',
            right,
            bottom,
            width,
            height,
            borderRadius: 100,
            backgroundColor,
            transform: [{ rotate: angle + 'deg' }],
          }}
        />
      ))}
      <Pine right={108} bottom={17} height={34} color="#264e42" />
      <Pine right={89} bottom={13} height={53} color="#264e42" />
      <Pine right={9} bottom={24} height={89} color="#193f38" />
      <Pine right={45} bottom={12} height={59} color="#193f38" />
    </View>
  )
}
