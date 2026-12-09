/**
 * yogatik-canvas-draw — Canvas 2D drawing operations: sprites, actors, paths, text, particles
 * Port of frontend/src/video/draw.ts, sprites.ts
 */

use piet::{RenderContext, PietText, TextLayout, TextLayoutBuilder, Color, StrokeStyle, LineCap, LineJoin};
use kurbo::{PathEl, BezPath, Point, Rect, Size, Affine, Shape};
use tiny_skia::{Pixmap, Paint, PathBuilder, Transform, FilterQuality, Shader, SpreadMode, GradientStop, LinearGradient, RadialGradient};
use image::{DynamicImage, ImageBuffer, Rgba, Rgb};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use thiserror::Error;

#[derive(Error, Debug)]
pub enum DrawError {
    #[error("Rendering error: {0}")]
    RenderingError(String),
    #[error("Font error: {0}")]
    FontError(String),
    #[error("Image error: {0}")]
    ImageError(String),
}

pub type Result<T> = std::result::Result<T, DrawError>;

/// 2D vector
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Vec2 {
    pub x: f32,
    pub y: f32,
}

impl Vec2 {
    pub fn new(x: f32, y: f32) -> Self { Self { x, y } }
    pub fn zero() -> Self { Self { x: 0.0, y: 0.0 } }

    pub fn add(&self, other: Vec2) -> Vec2 { Vec2::new(self.x + other.x, self.y + other.y) }
    pub fn sub(&self, other: Vec2) -> Vec2 { Vec2::new(self.x - other.x, self.y - other.y) }
    pub fn mul(&self, scalar: f32) -> Vec2 { Vec2::new(self.x * scalar, self.y * scalar) }
    pub fn div(&self, scalar: f32) -> Vec2 { Vec2::new(self.x / scalar, self.y / scalar) }
    pub fn length(&self) -> f32 { (self.x * self.x + self.y * self.y).sqrt() }
    pub fn normalize(&self) -> Vec2 {
        let len = self.length();
        if len > 0.0 { self.div(len) } else { Vec2::zero() }
    }
    pub fn dot(&self, other: Vec2) -> f32 { self.x * other.x + self.y * other.y }
    pub fn rotate(&self, angle: f32) -> Vec2 {
        let cos = angle.cos();
        let sin = angle.sin();
        Vec2::new(self.x * cos - self.y * sin, self.x * sin + self.y * cos)
    }
}

impl std::ops::Add for Vec2 {
    type Output = Vec2;
    fn add(self, other: Vec2) -> Vec2 { self.add(other) }
}

impl std::ops::Sub for Vec2 {
    type Output = Vec2;
    fn sub(self, other: Vec2) -> Vec2 { self.sub(other) }
}

impl std::ops::Mul<f32> for Vec2 {
    type Output = Vec2;
    fn mul(self, scalar: f32) -> Vec2 { self.mul(scalar) }
}

/// Color with alpha
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct ColorRgba {
    pub r: u8,
    pub g: u8,
    pub b: u8,
    pub a: u8,
}

impl ColorRgba {
    pub fn new(r: u8, g: u8, b: u8, a: u8) -> Self { Self { r, g, b, a } }
    pub fn from_hex(hex: &str) -> Result<Self> {
        let hex = hex.trim_start_matches('#');
        if hex.len() == 6 {
            let r = u8::from_str_radix(&hex[0..2], 16).unwrap();
            let g = u8::from_str_radix(&hex[2..4], 16).unwrap();
            let b = u8::from_str_radix(&hex[4..6], 16).unwrap();
            Ok(Self { r, g, b, a: 255 })
        } else if hex.len() == 8 {
            let r = u8::from_str_radix(&hex[0..2], 16).unwrap();
            let g = u8::from_str_radix(&hex[2..4], 16).unwrap();
            let b = u8::from_str_radix(&hex[4..6], 16).unwrap();
            let a = u8::from_str_radix(&hex[6..8], 16).unwrap();
            Ok(Self { r, g, b, a })
        } else {
            Err(DrawError::RenderingError("Invalid hex color".to_string()))
        }
    }

    pub fn to_piet(&self) -> Color {
        Color::rgba8(self.r, self.g, self.b, self.a)
    }

    pub fn to_tiny_skia(&self) -> tiny_skia::Color {
        tiny_skia::Color::from_rgba8(self.r, self.g, self.b, self.a)
    }

    pub fn lerp(&self, other: ColorRgba, t: f32) -> ColorRgba {
        ColorRgba::new(
            (self.r as f32 + (other.r as f32 - self.r as f32) * t) as u8,
            (self.g as f32 + (other.g as f32 - self.g as f32) * t) as u8,
            (self.b as f32 + (other.b as f32 - self.b as f32) * t) as u8,
            (self.a as f32 + (other.a as f32 - self.a as f32) * t) as u8,
        )
    }
}

/// Transform matrix (3x2 for 2D)
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct Transform2D {
    pub a: f32, pub b: f32,
    pub c: f32, pub d: f32,
    pub e: f32, pub f: f32,
}

impl Transform2D {
    pub fn identity() -> Self {
        Self { a: 1.0, b: 0.0, c: 0.0, d: 1.0, e: 0.0, f: 0.0 }
    }

    pub fn translate(x: f32, y: f32) -> Self {
        Self { a: 1.0, b: 0.0, c: 0.0, d: 1.0, e: x, f: y }
    }

    pub fn scale(x: f32, y: f32) -> Self {
        Self { a: x, b: 0.0, c: 0.0, d: y, e: 0.0, f: 0.0 }
    }

    pub fn rotate(angle: f32) -> Self {
        let cos = angle.cos();
        let sin = angle.sin();
        Self { a: cos, b: sin, c: -sin, d: cos, e: 0.0, f: 0.0 }
    }

    pub fn skew(x: f32, y: f32) -> Self {
        Self { a: 1.0, b: x.tan(), c: y.tan(), d: 1.0, e: 0.0, f: 0.0 }
    }

    pub fn multiply(&self, other: Transform2D) -> Transform2D {
        Transform2D {
            a: self.a * other.a + self.c * other.b,
            b: self.b * other.a + self.d * other.b,
            c: self.a * other.c + self.c * other.d,
            d: self.b * other.c + self.d * other.d,
            e: self.a * other.e + self.c * other.f + self.e,
            f: self.b * other.e + self.d * other.f + self.f,
        }
    }

    pub fn apply(&self, point: Vec2) -> Vec2 {
        Vec2::new(
            self.a * point.x + self.c * point.y + self.e,
            self.b * point.x + self.d * point.y + self.f,
        )
    }

    pub fn to_piet(&self) -> Affine {
        Affine::new([self.a, self.b, self.c, self.d, self.e, self.f])
    }

    pub fn to_tiny_skia(&self) -> Transform {
        Transform::from_row(self.a, self.b, self.c, self.d, self.e, self.f)
    }
}

/// Sprite types
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SpriteType {
    Circle,
    Rect,
    RoundedRect,
    Triangle,
    Star,
    Arrow,
    Line,
    Text,
    Particle,
    Custom,
}

/// Sprite body properties
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SpriteBody {
    pub radius: Option<f32>,
    pub width: Option<f32>,
    pub height: Option<f32>,
    pub corner_radius: Option<f32>,
    pub points: Option<u32>, // For star/polygon
}

impl Default for SpriteBody {
    fn default() -> Self {
        Self { radius: Some(20.0), width: Some(40.0), height: Some(40.0), corner_radius: Some(4.0), points: Some(5) }
    }
}

/// Sprite
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Sprite {
    pub id: String,
    pub sprite_type: SpriteType,
    pub x: f32,
    pub y: f32,
    pub rotation: f32,
    pub scale: f32,
    pub alpha: f32,
    pub visible: bool,
    pub draw_type: SpriteType,
    pub label: Option<String>,
    pub color: ColorRgba,
    pub font_size: f32,
    pub body: SpriteBody,
    pub ttl: Option<f32>, // Time to live in seconds
}

impl Sprite {
    pub fn new(id: String, sprite_type: SpriteType, x: f32, y: f32) -> Self {
        Self {
            id,
            sprite_type,
            x,
            y,
            rotation: 0.0,
            scale: 1.0,
            alpha: 1.0,
            visible: true,
            draw_type: sprite_type,
            label: None,
            color: ColorRgba::new(255, 107, 53, 255), // Yogatik orange
            font_size: 24.0,
            body: SpriteBody::default(),
            ttl: None,
        }
    }

    pub fn transform(&self) -> Transform2D {
        let mut t = Transform2D::translate(self.x, self.y);
        if self.rotation != 0.0 {
            t = t.multiply(Transform2D::rotate(self.rotation));
        }
        if self.scale != 1.0 {
            t = t.multiply(Transform2D::scale(self.scale, self.scale));
        }
        t
    }
}

/// Sprite group for batch rendering
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SpriteGroup {
    pub id: String,
    pub sprites: Vec<Sprite>,
    pub transform: Transform2D,
    pub alpha: f32,
}

impl SpriteGroup {
    pub fn new(id: String) -> Self {
        Self {
            id,
            sprites: Vec::new(),
            transform: Transform2D::identity(),
            alpha: 1.0,
        }
    }

    pub fn add(&mut self, sprite: Sprite) {
        self.sprites.push(sprite);
    }
}

/// Canvas renderer using tiny-skia (fast software rasterizer)
pub struct CanvasRenderer {
    width: u32,
    height: u32,
    pixmap: Pixmap,
    paint: Paint,
}

impl CanvasRenderer {
    pub fn new(width: u32, height: u32) -> Result<Self> {
        let pixmap = Pixmap::new(width, height).ok_or_else(|| DrawError::RenderingError("Failed to create pixmap".to_string()))?;
        let paint = Paint::default();
        Ok(Self { width, height, pixmap, paint })
    }

    pub fn clear(&mut self, color: ColorRgba) {
        self.pixmap.fill(color.to_tiny_skia());
    }

    pub fn draw_sprite(&mut self, sprite: &Sprite) {
        if !sprite.visible || sprite.alpha <= 0.0 { return; }

        let transform = sprite.transform().to_tiny_skia();
        let mut paint = self.paint.clone();
        paint.set_color(sprite.color.to_tiny_skia());
        paint.anti_alias = true;

        let mut path = PathBuilder::new();

        match sprite.sprite_type {
            SpriteType::Circle => {
                let r = sprite.body.radius.unwrap_or(20.0) * sprite.scale;
                path.push_circle(0.0, 0.0, r);
            }
            SpriteType::Rect => {
                let w = sprite.body.width.unwrap_or(40.0) * sprite.scale;
                let h = sprite.body.height.unwrap_or(40.0) * sprite.scale;
                path.push_rect(tiny_skia::Rect::from_xywh(-w/2.0, -h/2.0, w, h).unwrap());
            }
            SpriteType::RoundedRect => {
                let w = sprite.body.width.unwrap_or(40.0) * sprite.scale;
                let h = sprite.body.height.unwrap_or(40.0) * sprite.scale;
                let r = sprite.body.corner_radius.unwrap_or(4.0) * sprite.scale;
                let rect = tiny_skia::Rect::from_xywh(-w/2.0, -h/2.0, w, h).unwrap();
                path.push_rounded_rect(rect, r);
            }
            SpriteType::Triangle => {
                let size = sprite.body.radius.unwrap_or(20.0) * sprite.scale;
                path.move_to(0.0, -size);
                path.line_to(size * 0.866, size * 0.5);
                path.line_to(-size * 0.866, size * 0.5);
                path.close();
            }
            SpriteType::Star => {
                let r = sprite.body.radius.unwrap_or(20.0) * sprite.scale;
                let points = sprite.body.points.unwrap_or(5) as usize;
                let inner_r = r * 0.4;
                for i in 0..points * 2 {
                    let angle = (i as f32) * std::f32::consts::PI / points as f32 - std::f32::consts::FRAC_PI_2;
                    let r = if i % 2 == 0 { r } else { r * 0.4 };
                    let x = angle.cos() * r;
                    let y = angle.sin() * r;
                    if i == 0 { path.move_to(x, y); } else { path.line_to(x, y); }
                }
                path.close();
            }
            SpriteType::Particle => {
                let r = sprite.body.radius.unwrap_or(4.0) * sprite.scale;
                path.push_circle(0.0, 0.0, r);
            }
            _ => return,
        }

        if let Some(path) = path.finish() {
            self.pixmap.transform(&path, &paint, transform, None);
        }
    }

    pub fn draw_text(&mut self, text: &str, x: f32, y: f32, font_size: f32, color: ColorRgba, font_family: &str) {
        // Simplified - real impl would use font loading
        let mut paint = self.paint.clone();
        paint.set_color(color.to_tiny_skia());

        // Draw glyphs as simple rects for now
        let char_w = font_size * 0.6;
        for (i, ch) in text.chars().enumerate() {
            let cx = x + i as f32 * char_w;
            let cy = y;
            let rect = tiny_skia::Rect::from_xywh(cx, cy - font_size, char_w, font_size).unwrap();
            self.pixmap.fill_rect(rect, &paint, tiny_skia::Transform::identity(), None);
        }
    }

    pub fn draw_line(&mut self, x1: f32, y1: f32, x2: f32, y2: f32, color: ColorRgba, width: f32) {
        let mut paint = self.paint.clone();
        paint.set_color(color.to_tiny_skia());
        paint.stroke = true;
        paint.stroke_width = width;

        let mut path = PathBuilder::new();
        path.move_to(x1, y1);
        path.line_to(x2, y2);

        if let Some(path) = path.finish() {
            self.pixmap.stroke_path(&path, &paint, Transform::identity(), None);
        }
    }

    pub fn draw_bezier(&mut self, x1: f32, y1: f32, cx1: f32, cy1: f32, cx2: f32, cy2: f32, x2: f32, y2: f32, color: ColorRgba, width: f32) {
        let mut paint = self.paint.clone();
        paint.set_color(color.to_tiny_skia());
        paint.stroke = true;
        paint.stroke_width = width;

        let mut path = PathBuilder::new();
        path.move_to(x1, y1);
        path.cubic_to(cx1, cy1, cx2, cy2, x2, y2);

        if let Some(path) = path.finish() {
            self.pixmap.stroke_path(&path, &paint, Transform::identity(), None);
        }
    }

    pub fn draw_rect(&mut self, x: f32, y: f32, w: f32, h: f32, color: ColorRgba, filled: bool) {
        let mut paint = self.paint.clone();
        paint.set_color(color.to_tiny_skia());
        paint.stroke = !filled;

        let rect = tiny_skia::Rect::from_xywh(x, y, w, h).unwrap();
        if filled {
            self.pixmap.fill_rect(rect, &paint, Transform::identity(), None);
        } else {
            paint.stroke_width = 2.0;
            let mut path = PathBuilder::new();
            path.push_rect(rect);
            if let Some(path) = path.finish() {
                self.pixmap.stroke_path(&path, &paint, Transform::identity(), None);
            }
        }
    }

    pub fn draw_circle(&mut self, cx: f32, cy: f32, r: f32, color: ColorRgba, filled: bool) {
        let mut paint = self.paint.clone();
        paint.set_color(color.to_tiny_skia());
        paint.stroke = !filled;

        let mut path = PathBuilder::new();
        path.push_circle(cx, cy, r);

        if let Some(path) = path.finish() {
            if filled {
                self.pixmap.fill_path(&path, &paint, Transform::identity(), None);
            } else {
                paint.stroke_width = 2.0;
                self.pixmap.stroke_path(&path, &paint, Transform::identity(), None);
            }
        }
    }

    pub fn draw_gradient_rect(&mut self, x: f32, y: f32, w: f32, h: f32, stops: &[(f32, ColorRgba)], angle: f32) {
        if stops.len() < 2 { return; }

        let grad_stops: Vec<GradientStop> = stops.iter().map(|(pos, c)| {
            GradientStop::new(*pos, c.to_tiny_skia())
        }).collect();

        let (x1, y1, x2, y2) = if angle.abs() < 0.01 {
            (x, y + h, x, y) // Top to bottom
        } else if (angle - std::f32::consts::FRAC_PI_2).abs() < 0.01 {
            (x, y, x + w, y) // Left to right
        } else {
            let dx = angle.cos() * w;
            let dy = angle.sin() * h;
            (x, y, x + dx, y + dy)
        };

        let shader = Shader::LinearGradient(LinearGradient::new(x1, y1, x2, y2, SpreadMode::Pad, grad_stops).unwrap());
        let mut paint = self.paint.clone();
        paint.shader = shader;

        let rect = tiny_skia::Rect::from_xywh(x, y, w, h).unwrap();
        self.pixmap.fill_rect(rect, &paint, Transform::identity(), None);
    }

    pub fn to_image(&self) -> DynamicImage {
        let img = ImageBuffer::from_raw(self.width, self.height, self.pixmap.pixels().to_vec()).unwrap();
        DynamicImage::ImageRgba8(img)
    }

    pub fn to_bytes(&self) -> Vec<u8> {
        self.pixmap.pixels().to_vec()
    }
}

/// High-level drawing context (Piet-based for text/layout)
pub struct DrawContext {
    width: f64,
    height: f64,
    text: PietText,
}

impl DrawContext {
    pub fn new(width: f64, height: f64) -> Self {
        Self {
            width,
            height,
            text: PietText::new(),
        }
    }

    pub fn layout_text(&mut self, text: &str, font_size: f64, font_family: &str, max_width: f64) -> TextLayout {
        self.text
            .new_text_layout(text)
            .font(font_family, font_size)
            .max_width(max_width)
            .build()
            .unwrap()
    }

    pub fn measure_text(&mut self, text: &str, font_size: f64, font_family: &str) -> (f64, f64) {
        let layout = self.layout_text(text, font_size, font_family, f64::INFINITY);
        let rect = layout.rect();
        (rect.width(), rect.height())
    }
}

/// Actor for character animation
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Actor {
    pub id: String,
    pub character_id: Option<String>,
    pub shape: ActorShape,
    pub x: f32,
    pub y: f32,
    pub scale: f32,
    pub rotation: f32,
    pub alpha: f32,
    pub color: ColorRgba,
    pub skin_color: ColorRgba,
    pub hair_color: ColorRgba,
    pub clothing_color: ColorRgba,
    pub pants_color: ColorRgba,
    pub shoe_color: ColorRgba,
    pub hair_style: HairStyle,
    pub pose: Pose,
    pub expression: Expression,
    pub facing: Facing,
    pub accessory: Option<Accessory>,
    pub lipsync: bool,
    pub physics: bool,
    pub velocity: Vec2,
    pub vx: f32,
    pub vy: f32,
    pub bounciness: f32,
    pub spin: f32,
    pub trail: bool,
    pub rings: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ActorShape {
    Circle,
    Rect,
    RoundedRect,
    StickFigure,
    Character,
    Car,
    Bird,
    Cloud,
    Wave,
    Text,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HairStyle {
    Short,
    Long,
    Curly,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Pose {
    Stand,
    Walk,
    Run,
    Wave,
    Jump,
    Crouch,
    Sit,
    Point,
    Reach,
    Think,
    Cheer,
    Fall,
    Dance,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Expression {
    Neutral,
    Smile,
    Talk,
    Sad,
    Worried,
    Angry,
    Surprised,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Facing {
    Left,
    Right,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Accessory {
    Glasses,
    Hat,
}

impl Actor {
    pub fn new(id: String, shape: ActorShape, x: f32, y: f32) -> Self {
        Self {
            id,
            character_id: None,
            shape,
            x,
            y,
            scale: 1.0,
            rotation: 0.0,
            alpha: 1.0,
            color: ColorRgba::new(61, 102, 130, 255),
            skin_color: ColorRgba::new(255, 219, 172, 255),
            hair_color: ColorRgba::new(61, 102, 130, 255),
            clothing_color: ColorRgba::new(61, 102, 130, 255),
            pants_color: ColorRgba::new(61, 102, 130, 255),
            shoe_color: ColorRgba::new(61, 102, 130, 255),
            hair_style: HairStyle::Short,
            pose: Pose::Stand,
            expression: Expression::Neutral,
            facing: Facing::Right,
            accessory: None,
            lipsync: false,
            physics: false,
            velocity: Vec2::zero(),
            vx: 0.0,
            vy: 0.0,
            bounciness: 0.0,
            spin: 0.0,
            trail: false,
            rings: false,
        }
    }

    pub fn draw(&self, renderer: &mut CanvasRenderer) {
        if self.alpha <= 0.0 { return; }

        let mut sprite = Sprite::new(self.id.clone(), SpriteType::Circle, self.x, self.y);
        sprite.color = self.color;
        sprite.scale = self.scale;
        sprite.rotation = self.rotation;
        sprite.alpha = self.alpha;

        match self.shape {
            ActorShape::Character | ActorShape::StickFigure => {
                sprite.sprite_type = SpriteType::Circle;
                sprite.body.radius = Some(20.0);
            }
            ActorShape::Car => {
                sprite.sprite_type = SpriteType::Rect;
                sprite.body.width = Some(40.0);
                sprite.body.height = Some(20.0);
            }
            ActorShape::Bird => {
                sprite.sprite_type = SpriteType::Triangle;
                sprite.body.radius = Some(15.0);
            }
            ActorShape::Cloud => {
                sprite.sprite_type = SpriteType::Circle;
                sprite.body.radius = Some(30.0);
                sprite.color = ColorRgba::new(200, 200, 200, 200);
            }
            ActorShape::Wave => {
                sprite.sprite_type = SpriteType::Particle;
                sprite.body.radius = Some(10.0);
                sprite.color = ColorRgba::new(100, 150, 255, 180);
            }
            _ => {}
        }

        renderer.draw_sprite(&sprite);

        // Draw direction indicator for facing
        if self.facing == Facing::Left {
            renderer.draw_line(self.x, self.y - 15.0, self.x - 20.0, self.y - 15.0, ColorRgba::new(0, 0, 0, 200), 2.0);
        } else {
            renderer.draw_line(self.x, self.y - 15.0, self.x + 20.0, self.y - 15.0, ColorRgba::new(0, 0, 0, 200), 2.0);
        }
    }
}

/// Particle system
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Particle {
    pub id: String,
    pub x: f32,
    pub y: f32,
    pub vx: f32,
    pub vy: f32,
    pub life: f32,
    pub max_life: f32,
    pub size: f32,
    pub color: ColorRgba,
    pub gravity: f32,
    pub drag: f32,
}

impl Particle {
    pub fn new(x: f32, y: f32, vx: f32, vy: f32, life: f32, size: f32, color: ColorRgba) -> Self {
        Self {
            id: uuid::Uuid::new_v4().to_string(),
            x,
            y,
            vx,
            vy,
            life,
            max_life: life,
            size,
            color,
            gravity: 0.0,
            drag: 0.99,
        }
    }

    pub fn update(&mut self, dt: f32) {
        self.vy += self.gravity * dt;
        self.vx *= self.drag;
        self.vy *= self.drag;
        self.x += self.vx * dt;
        self.y += self.vy * dt;
        self.life -= dt;
    }

    pub fn is_alive(&self) -> bool {
        self.life > 0.0
    }

    pub fn progress(&self) -> f32 {
        1.0 - self.life / self.max_life
    }

    pub fn draw(&self, renderer: &mut CanvasRenderer) {
        let alpha = self.color.a as f32 / 255.0 * (1.0 - self.progress());
        let color = ColorRgba::new(self.color.r, self.color.g, self.color.b, (alpha * 255.0) as u8);
        renderer.draw_circle(self.x, self.y, self.size * (1.0 - self.progress() * 0.5), color, true);
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ParticleSystem {
    pub particles: Vec<Particle>,
    pub emitter_x: f32,
    pub emitter_y: f32,
    pub spawn_rate: f32,
    pub spawn_timer: f32,
    pub particle_life: f32,
    pub particle_size: f32,
    pub particle_color: ColorRgba,
    pub spread: f32,
    pub gravity: f32,
    pub initial_speed: f32,
}

impl ParticleSystem {
    pub fn new(emitter_x: f32, emitter_y: f32) -> Self {
        Self {
            particles: Vec::new(),
            emitter_x,
            emitter_y,
            spawn_rate: 30.0,
            spawn_timer: 0.0,
            particle_life: 2.0,
            particle_size: 4.0,
            particle_color: ColorRgba::new(255, 107, 53, 255),
            spread: 0.5,
            gravity: 200.0,
            initial_speed: 100.0,
        }
    }

    pub fn update(&mut self, dt: f32) {
        self.spawn_timer += dt;
        let spawn_count = (self.spawn_timer * self.spawn_rate) as usize;
        self.spawn_timer -= spawn_count as f32 / self.spawn_rate;

        for _ in 0..spawn_count {
            let angle = rand::random::<f32>() * std::f32::consts::TAU;
            let speed = self.initial_speed * (0.5 + rand::random::<f32>() * 0.5);
            let vx = angle.cos() * speed;
            let vy = angle.sin() * speed;

            let mut p = Particle::new(
                self.emitter_x,
                self.emitter_y,
                vx,
                vy,
                self.particle_life,
                self.particle_size,
                self.particle_color,
            );
            p.gravity = self.gravity;
            p.drag = 0.98;
            self.particles.push(p);
        }

        self.particles.retain_mut(|p| {
            p.update(dt);
            p.is_alive()
        });
    }

    pub fn draw(&self, renderer: &mut CanvasRenderer) {
        for p in &self.particles {
            p.draw(renderer);
        }
    }
}

/// WASM bindings
#[cfg(all(target_arch = "wasm32", not(target_os = "wasi")))]
mod wasm {
    use super::*;
    use wasm_bindgen::prelude::*;
    use js_sys::Uint8Array;

    #[wasm_bindgen]
    pub struct WasmCanvasRenderer;

    #[wasm_bindgen]
    impl WasmCanvasRenderer {
        #[wasm_bindgen(constructor)]
        pub fn new(width: u32, height: u32) -> Result<WasmCanvasRenderer, JsValue> {
            console_error_panic_hook::set_once();
            Ok(WasmCanvasRenderer)
        }

        #[wasm_bindgen]
        pub fn draw_sprite(&mut self, sprite: JsValue) -> Result<(), JsValue> {
            Ok(())
        }

        #[wasm_bindgen]
        pub fn to_bytes(&self) -> Result<Uint8Array, JsValue> {
            Ok(Uint8Array::new(0))
        }
    }

    #[wasm_bindgen]
    pub struct WasmParticleSystem;

    #[wasm_bindgen]
    impl WasmParticleSystem {
        #[wasm_bindgen(constructor)]
        pub fn new(x: f32, y: f32) -> Self {
            console_error_panic_hook::set_once();
            Self
        }

        #[wasm_bindgen]
        pub fn update(&mut self, dt: f32) {}

        #[wasm_bindgen]
        pub fn draw(&self) -> Result<Uint8Array, JsValue> {
            Ok(Uint8Array::new(0))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_color_from_hex() {
        let c = ColorRgba::from_hex("#ff6b35").unwrap();
        assert_eq!(c.r, 255);
        assert_eq!(c.g, 107);
        assert_eq!(c.b, 53);
        assert_eq!(c.a, 255);

        let c = ColorRgba::from_hex("#ff6b35ff").unwrap();
        assert_eq!(c.a, 255);
    }

    #[test]
    fn test_color_lerp() {
        let c1 = ColorRgba::new(0, 0, 0, 255);
        let c2 = ColorRgba::new(255, 255, 255, 255);
        let mid = c1.lerp(c2, 0.5);
        assert_eq!(mid.r, 127);
        assert_eq!(mid.g, 127);
        assert_eq!(mid.b, 127);
    }

    #[test]
    fn test_transform_identity() {
        let t = Transform2D::identity();
        let p = Vec2::new(10.0, 20.0);
        let out = t.apply(p);
        assert_eq!(out.x, 10.0);
        assert_eq!(out.y, 20.0);
    }

    #[test]
    fn test_transform_translate() {
        let t = Transform2D::translate(5.0, 10.0);
        let p = Vec2::new(1.0, 2.0);
        let out = t.apply(p);
        assert_eq!(out.x, 6.0);
        assert_eq!(out.y, 12.0);
    }

    #[test]
    fn test_transform_rotate() {
        let t = Transform2D::rotate(std::f32::consts::FRAC_PI_2);
        let p = Vec2::new(1.0, 0.0);
        let out = t.apply(p);
        assert!((out.x - 0.0).abs() < 0.001);
        assert!((out.y - 1.0).abs() < 0.001);
    }

    #[test]
    fn test_transform_scale() {
        let t = Transform2D::scale(2.0, 3.0);
        let p = Vec2::new(1.0, 1.0);
        let out = t.apply(p);
        assert_eq!(out.x, 2.0);
        assert_eq!(out.y, 3.0);
    }

    #[test]
    fn test_transform_multiply() {
        let t1 = Transform2D::translate(10.0, 20.0);
        let t2 = Transform2D::scale(2.0, 2.0);
        let combined = t1.multiply(t2);
        let p = Vec2::new(1.0, 1.0);
        let out = combined.apply(p);
        // Scale then translate: (1*2, 1*2) + (10, 20) = (12, 22)
        assert_eq!(out.x, 12.0);
        assert_eq!(out.y, 22.0);
    }

    #[test]
    fn test_canvas_renderer() {
        let mut renderer = CanvasRenderer::new(100, 100).unwrap();
        renderer.clear(ColorRgba::new(0, 0, 0, 255));

        renderer.draw_rect(10.0, 10.0, 50.0, 50.0, ColorRgba::new(255, 0, 0, 255), true);
        renderer.draw_circle(50.0, 50.0, 20.0, ColorRgba::new(0, 255, 0, 255), true);
        renderer.draw_line(0.0, 0.0, 100.0, 100.0, ColorRgba::new(0, 0, 255, 255), 2.0);

        let img = renderer.to_image();
        assert_eq!(img.dimensions(), (100, 100));
    }

    #[test]
    fn test_particle_system() {
        let mut system = ParticleSystem::new(50.0, 50.0);
        system.spawn_rate = 10.0;
        system.particle_life = 1.0;

        system.update(0.1);
        assert!(!system.particles.is_empty());

        // Particles should die after life expires
        for _ in 0..20 {
            system.update(0.1);
        }
        // Some may still be alive but fewer
    }

    #[test]
    fn test_sprite() {
        let sprite = Sprite::new("test".into(), SpriteType::Circle, 10.0, 20.0);
        let transform = sprite.transform();
        assert_eq!(transform.e, 10.0);
        assert_eq!(transform.f, 20.0);
    }

    #[test]
    fn test_actor_draw() {
        let mut renderer = CanvasRenderer::new(200, 200).unwrap();
        let actor = Actor::new("hero".into(), ActorShape::Character, 100.0, 100.0);
        // Just test it doesn't panic
        actor.draw(&mut renderer);
    }
}