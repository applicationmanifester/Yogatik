/**
 * Built-in Game Development Skills (offline equivalent of awesome-gamedev-agent-skills)
 *
 * Version-pinned, portable SKILL.md-compatible bundles for major game engines
 * and cross-engine disciplines, ready for routeSkills() and loadSkillOnDemand().
 */

export const GAMEDEV_SKILLS = [
  {
    id: 'godot-4-gdscript',
    name: 'Godot 4 GDScript & Scene Tree',
    engine: 'godot',
    version: '4.3',
    tags: ['godot', 'gdscript', 'scenes', 'physics', 'signals'],
    description: 'Godot 4.x typed GDScript, CharacterBody2D/3D physics, signals, and scene composition.',
    markdown: `---
name: godot-4-gdscript
engine: godot
version: 4.3
tags: [godot, gdscript, scenes, physics, signals]
---
# Godot 4.x Guidelines
- Use typed GDScript (\`var speed: float = 200.0\`, \`func _physics_process(delta: float) -> void:\`).
- Use \`CharacterBody2D\` / \`CharacterBody3D\` with \`velocity\` and \`move_and_slide()\` (no \`move_and_slide(velocity)\` from Godot 3).
- Prefer \`@export\` and \`@onready\` annotations over \`export\` / \`onready\`.
- Decouple nodes with typed signals (\`signal health_changed(new_value: int)\`) and \`call_deferred\` for safe scene tree mutations.`,
  },
  {
    id: 'unity-csharp-urp',
    name: 'Unity C# & Input System',
    engine: 'unity',
    version: '2022.3+',
    tags: ['unity', 'csharp', 'physics', 'input-system', 'scriptableobject'],
    description: 'Unity MonoBehaviour lifecycle, New Input System, ScriptableObjects, and FixedUpdate physics.',
    markdown: `---
name: unity-csharp-urp
engine: unity
version: 2022.3+
tags: [unity, csharp, physics, input-system, scriptableobject]
---
# Unity C# Guidelines
- Cache component references in \`Awake()\` rather than calling \`GetComponent<T>()\` in \`Update()\`.
- Put physics forces and \`Rigidbody\` movement in \`FixedUpdate()\`, input polling in \`Update()\`.
- Use \`ScriptableObject\` assets for shared config/data instead of hardcoded constants or singletons.
- Prefer the new \`InputSystem\` (\`InputAction\`) over legacy \`Input.GetAxis\`.`,
  },
  {
    id: 'unreal-5-gameplay',
    name: 'Unreal Engine 5 C++ & Enhanced Input',
    engine: 'unreal',
    version: '5.4',
    tags: ['unreal', 'ue5', 'cpp', 'blueprints', 'enhanced-input'],
    description: 'UE5 Actor/Component architecture, UPROPERTY/UFUNCTION macros, and Enhanced Input.',
    markdown: `---
name: unreal-5-gameplay
engine: unreal
version: 5.4
tags: [unreal, ue5, cpp, blueprints, enhanced-input]
---
# Unreal Engine 5 Guidelines
- Expose C++ properties cleanly with \`UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="...")\`.
- Use \`TObjectPtr<T>\` for header pointer properties in UE5.
- Bind player controls via \`UEnhancedInputComponent\` and \`UInputAction\` assets.
- Keep heavy tick logic disabled (\`PrimaryActorTick.bCanEverTick = false\`) unless required.`,
  },
  {
    id: 'phaser-3-web',
    name: 'Phaser 3 Web Game Engine',
    engine: 'phaser',
    version: '3.80+',
    tags: ['phaser', 'html5', 'canvas', 'webgl', 'arcade-physics'],
    description: 'Phaser 3 Scene lifecycle (preload, create, update), Arcade Physics, and object pooling.',
    markdown: `---
name: phaser-3-web
engine: phaser
version: 3.80+
tags: [phaser, html5, canvas, webgl, arcade-physics]
---
# Phaser 3 Guidelines
- Structure games into focused \`Phaser.Scene\` classes (\`BootScene\`, \`GameScene\`, \`UIScene\`).
- Use \`this.physics.add.group()\` with \`maxSize\` for object pooling (bullets, particles, enemies).
- Normalize diagonal movement vectors and scale by \`delta\` when not using Arcade velocity.
- Clean up event listeners in \`scene.events.once('shutdown', ...)\`.`,
  },
  {
    id: 'threejs-webgl-r3f',
    name: 'Three.js & WebGL 3D',
    engine: 'threejs',
    version: '0.168+',
    tags: ['threejs', 'webgl', 'shaders', '3d', 'r3f'],
    description: 'Three.js / React Three Fiber 60fps rendering, InstancedMesh, and resource disposal.',
    markdown: `---
name: threejs-webgl-r3f
engine: threejs
version: 0.168+
tags: [threejs, webgl, shaders, 3d, r3f]
---
# Three.js Guidelines
- Use \`THREE.InstancedMesh\` for repeated geometry (particles, foliage, projectiles).
- Always dispose geometries, materials, and textures on unmount to prevent WebGL memory leaks.
- Clamp \`delta\` (\`Math.min(clock.getDelta(), 0.05)\`) to avoid physics/animation tunneling on tab switch.`,
  },
  {
    id: 'bevy-rust-ecs',
    name: 'Bevy Rust ECS',
    engine: 'bevy',
    version: '0.14',
    tags: ['bevy', 'rust', 'ecs', 'systems', 'resources'],
    description: 'Bevy Entity-Component-System patterns, Queries, Events, and State transitions.',
    markdown: `---
name: bevy-rust-ecs
engine: bevy
version: 0.14
tags: [bevy, rust, ecs, systems, resources]
---
# Bevy ECS Guidelines
- Keep components small and data-only (\`#[derive(Component)]\`); put behavior in systems.
- Use \`EventReader<T>\` / \`EventWriter<T>\` for decoupled system communication.
- Gate gameplay systems with \`.run_if(in_state(GameState::Playing))\`.`,
  },
  {
    id: 'gamedev-game-feel',
    name: 'Cross-Engine Game Feel & Juice',
    engine: 'cross-engine',
    version: '1.0',
    tags: ['game-feel', 'juice', 'camera', 'hitstop', 'audio', 'ui'],
    description: 'Universal game feel techniques: hit-stop, screen shake, coyote time, input buffering, and feedback.',
    markdown: `---
name: gamedev-game-feel
engine: cross-engine
version: 1.0
tags: [game-feel, juice, camera, hitstop, audio, ui]
---
# Game Feel & Juice Guidelines
- **Input Buffering & Coyote Time**: Allow jump/action inputs 80–120ms before landing or after leaving a ledge.
- **Hit-Stop & Screen Shake**: Pause or slow time-scale briefly (30–70ms) on heavy impacts with damped trauma-based camera shake.
- **Audio & Visual Feedback**: Pair every player action with immediate SFX pitch-variation and particle/flash feedback.`,
  },
]

/**
 * Resolve a built-in game-dev skill's raw SKILL.md markdown by ID.
 * @param {string} skillId
 * @returns {string}
 */
export function resolveBuiltinGamedevSkill(skillId) {
  const found = GAMEDEV_SKILLS.find((s) => s.id === skillId)
  if (!found) {
    throw new Error(`Unknown built-in gamedev skill: ${skillId}`)
  }
  return found.markdown
}
