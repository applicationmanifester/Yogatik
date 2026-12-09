/**
 * yogatik-physics — Rigid body physics: broad/narrow phase, constraints, collision resolution
 * Port of frontend/src/video/physics.ts
 */

use nalgebra::{Vector2, Point2, Isometry2, RealField};
use parry2d::query::{Contact, ContactManifold};
use parry2d::shape::{Ball, Cuboid, RoundCuboid, Segment, Triangle, ConvexPolygon, Shape};
use parry2d::math::{Isometry as ParryIsometry, Real};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use thiserror::Error;

#[derive(Error, Debug)]
pub enum PhysicsError {
    #[error("Invalid body: {0}")]
    InvalidBody(String),
    #[error("Constraint error: {0}")]
    ConstraintError(String),
    #[error("Simulation error: {0}")]
    SimulationError(String),
}

pub type Result<T> = std::result::Result<T, PhysicsError>;

/// 2D vector type alias
pub type Vec2 = Vector2<f32>;

/// Body types
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BodyType {
    Dynamic,
    Static,
    Kinematic,
}

/// Rigid body
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Body {
    pub id: u64,
    pub body_type: BodyType,
    pub position: Vec2,
    pub rotation: f32,
    pub velocity: Vec2,
    pub angular_velocity: f32,
    pub force: Vec2,
    pub torque: f32,
    pub mass: f32,
    pub inv_mass: f32,
    pub inertia: f32,
    pub inv_inertia: f32,
    pub restitution: f32,
    pub friction: f32,
    pub linear_damping: f32,
    pub angular_damping: f32,
    pub gravity_scale: f32,
    pub shape: BodyShape,
    pub awake: bool,
    pub user_data: HashMap<String, serde_json::Value>,
}

impl Body {
    pub fn new_dynamic(id: u64, position: Vec2, mass: f32, shape: BodyShape) -> Self {
        let (inertia, inv_inertia) = shape.mass_properties(mass);
        Self {
            id,
            body_type: BodyType::Dynamic,
            position,
            rotation: 0.0,
            velocity: Vec2::zeros(),
            angular_velocity: 0.0,
            force: Vec2::zeros(),
            torque: 0.0,
            mass,
            inv_mass: if mass > 0.0 { 1.0 / mass } else { 0.0 },
            inertia,
            inv_inertia: if inertia > 0.0 { 1.0 / inertia } else { 0.0 },
            restitution: 0.3,
            friction: 0.5,
            linear_damping: 0.01,
            angular_damping: 0.01,
            gravity_scale: 1.0,
            shape,
            awake: true,
            user_data: HashMap::new(),
        }
    }

    pub fn new_static(id: u64, position: Vec2, shape: BodyShape) -> Self {
        let (inertia, _) = shape.mass_properties(0.0);
        Self {
            id,
            body_type: BodyType::Static,
            position,
            rotation: 0.0,
            velocity: Vec2::zeros(),
            angular_velocity: 0.0,
            force: Vec2::zeros(),
            torque: 0.0,
            mass: 0.0,
            inv_mass: 0.0,
            inertia,
            inv_inertia: 0.0,
            restitution: 0.3,
            friction: 0.5,
            linear_damping: 0.0,
            angular_damping: 0.0,
            gravity_scale: 0.0,
            shape,
            awake: false,
            user_data: HashMap::new(),
        }
    }

    pub fn apply_force(&mut self, force: Vec2) {
        if self.body_type == BodyType::Dynamic {
            self.force += force;
        }
    }

    pub fn apply_impulse(&mut self, impulse: Vec2, point: Vec2) {
        if self.body_type == BodyType::Dynamic {
            self.velocity += impulse * self.inv_mass;
            let r = point - self.position;
            self.angular_velocity += r.x * impulse.y - r.y * impulse.x * self.inv_inertia;
        }
    }

    pub fn apply_force_at_point(&mut self, force: Vec2, point: Vec2) {
        if self.body_type == BodyType::Dynamic {
            self.force += force;
            let r = point - self.position;
            self.torque += r.x * force.y - r.y * force.x;
        }
    }

    pub fn world_to_local(&self, point: Vec2) -> Vec2 {
        let cos = self.rotation.cos();
        let sin = self.rotation.sin();
        let dx = point.x - self.position.x;
        let dy = point.y - self.position.y;
        Vec2::new(cos * dx + sin * dy, -sin * dx + cos * dy)
    }

    pub fn local_to_world(&self, point: Vec2) -> Vec2 {
        let cos = self.rotation.cos();
        let sin = self.rotation.sin();
        Vec2::new(
            self.position.x + cos * point.x - sin * point.y,
            self.position.y + sin * point.x + cos * point.y,
        )
    }
}

/// Body shapes
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type")]
pub enum BodyShape {
    Circle { radius: f32 },
    Box { half_extents: Vec2 },
    Capsule { half_height: f32, radius: f32 },
    ConvexPolygon { vertices: Vec<Vec2> },
    Segment { a: Vec2, b: Vec2 },
}

impl BodyShape {
    pub fn mass_properties(&self, mass: f32) -> (f32, f32) {
        if mass <= 0.0 {
            return (0.0, 0.0);
        }
        match self {
            BodyShape::Circle { radius } => {
                let i = 0.5 * mass * radius * radius;
                (i, 1.0 / i)
            }
            BodyShape::Box { half_extents } => {
                let w = half_extents.x * 2.0;
                let h = half_extents.y * 2.0;
                let i = mass * (w * w + h * h) / 12.0;
                (i, 1.0 / i)
            }
            BodyShape::Capsule { half_height, radius } => {
                let h = half_height * 2.0;
                let i = mass * (0.25 * radius * radius + h * h / 12.0 + 0.5 * radius * h);
                (i, 1.0 / i)
            }
            BodyShape::ConvexPolygon { vertices } => {
                // Approximate as box
                let (min_x, max_x, min_y, max_y) = vertices.iter().fold(
                    (f32::INFINITY, f32::NEG_INFINITY, f32::INFINITY, f32::NEG_INFINITY),
                    |(min_x, max_x, min_y, max_y), v| {
                        (min_x.min(v.x), max_x.max(v.x), min_y.min(v.y), max_y.max(v.y))
                    }
                );
                let w = max_x - min_x;
                let h = max_y - min_y;
                let i = mass * (w * w + h * h) / 12.0;
                (i, 1.0 / i)
            }
            BodyShape::Segment { a, b } => {
                let len = (b - a).norm();
                let i = mass * len * len / 12.0;
                (i, 1.0 / i)
            }
        }
    }

    pub fn aabb(&self, position: Vec2, rotation: f32) -> Aabb {
        let cos = rotation.cos();
        let sin = rotation.sin();
        match self {
            BodyShape::Circle { radius } => {
                Aabb {
                    min: position - Vec2::new(*radius, *radius),
                    max: position + Vec2::new(*radius, *radius),
                }
            }
            BodyShape::Box { half_extents } => {
                let corners = [
                    Vec2::new(-half_extents.x, -half_extents.y),
                    Vec2::new(half_extents.x, -half_extents.y),
                    Vec2::new(half_extents.x, half_extents.y),
                    Vec2::new(-half_extents.x, half_extents.y),
                ];
                let rot_cos = rotation.cos();
                let rot_sin = rotation.sin();
                let mut min = Vec2::new(f32::INFINITY, f32::INFINITY);
                let mut max = Vec2::new(f32::NEG_INFINITY, f32::NEG_INFINITY);
                for c in corners {
                    let x = cos * c.x - sin * c.y;
                    let y = sin * c.x + cos * c.y;
                    min.x = min.x.min(x);
                    min.y = min.y.min(y);
                    max.x = max.x.max(x);
                    max.y = max.y.max(y);
                }
                Aabb { min: min + position, max: max + position }
            }
            BodyShape::Capsule { half_height, radius } => {
                let h = *half_height + *radius;
                Aabb {
                    min: position - Vec2::new(*radius, h),
                    max: position + Vec2::new(*radius, h),
                }
            }
            BodyShape::ConvexPolygon { vertices } => {
                let rot_cos = rotation.cos();
                let rot_sin = rotation.sin();
                let mut min = Vec2::new(f32::INFINITY, f32::INFINITY);
                let mut max = Vec2::new(f32::NEG_INFINITY, f32::NEG_INFINITY);
                for v in vertices {
                    let x = rotation.cos() * v.x - rotation.sin() * v.y;
                    let y = rotation.sin() * v.x + rotation.cos() * v.y;
                    min.x = min.x.min(x);
                    min.y = min.y.min(y);
                    max.x = max.x.max(x);
                    max.y = max.y.max(y);
                }
                Aabb { min: min + position, max: max + position }
            }
            BodyShape::Segment { a, b } => {
                let rot_cos = rotation.cos();
                let rot_sin = rotation.sin();
                let p1 = Vec2::new(cos * a.x - sin * a.y, sin * a.x + cos * a.y);
                let p2 = Vec2::new(cos * b.x - sin * b.y, sin * b.x + cos * b.y);
                let min = Vec2::new(p1.x.min(p2.x), p1.y.min(p2.y)) + position;
                let max = Vec2::new(p1.x.max(p2.x), p1.y.max(p2.y)) + position;
                Aabb { min, max }
            }
        }
    }
}

/// Axis-aligned bounding box
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct Aabb {
    pub min: Vec2,
    pub max: Vec2,
}

impl Aabb {
    pub fn intersects(&self, other: &Aabb) -> bool {
        self.min.x <= other.max.x && self.max.x >= other.min.x &&
        self.min.y <= other.max.y && self.max.y >= other.min.y
    }

    pub fn contains(&self, point: Vec2) -> bool {
        point.x >= self.min.x && point.x <= self.max.x &&
        point.y >= self.min.y && point.y <= self.max.y
    }

    pub fn center(&self) -> Vec2 {
        (self.min + self.max) * 0.5
    }

    pub fn extents(&self) -> Vec2 {
        self.max - self.min
    }
}

/// Physics world
pub struct World {
    pub bodies: HashMap<u64, Body>,
    pub gravity: Vec2,
    pub time_step: f32,
    pub velocity_iterations: u32,
    pub position_iterations: u32,
    pub broad_phase: BroadPhase,
    pub contacts: Vec<ContactManifold>,
    pub joints: Vec<Box<dyn Joint>>,
    pub next_body_id: u64,
    pub sleeping: bool,
}

impl World {
    pub fn new(gravity: Vec2) -> Self {
        Self {
            bodies: HashMap::new(),
            gravity,
            time_step: 1.0 / 60.0,
            velocity_iterations: 8,
            position_iterations: 3,
            broad_phase: BroadPhase::new(),
            contacts: Vec::new(),
            joints: Vec::new(),
            next_body_id: 1,
            sleeping: false,
        }
    }

    pub fn add_body(&mut self, mut body: Body) -> u64 {
        let id = self.next_body_id;
        self.next_body_id += 1;
        body.id = id;

        // Initialize broad phase
        self.broad_phase.add_body(id, body.shape.aabb(body.position, body.rotation));

        self.bodies.insert(id, body);
        id
    }

    pub fn remove_body(&mut self, id: u64) -> bool {
        if self.bodies.remove(&id).is_some() {
            self.broad_phase.remove_body(id);
            true
        } else {
            false
        }
    }

    pub fn step(&mut self) {
        if self.sleeping { return; }

        let dt = self.time_step;

        // Apply gravity
        for body in self.bodies.values_mut() {
            if body.body_type == BodyType::Dynamic && body.awake {
                body.force += body.mass * self.gravity * body.gravity_scale;
            }
        }

        // Apply forces
        for body in self.bodies.values_mut() {
            if body.body_type == BodyType::Dynamic && body.awake {
                body.velocity += body.force * body.inv_mass * self.time_step;
                body.angular_velocity += body.torque * body.inv_inertia * self.time_step;

                // Apply damping
                body.velocity *= (1.0 - body.linear_damping).max(0.0);
                body.angular_velocity *= (1.0 - body.angular_damping).max(0.0);

                // Clear forces
                body.force = Vec2::zeros();
                body.torque = 0.0;
            }
        }

        // Broad phase
        let pairs = self.broad_phase.potential_pairs();

        // Narrow phase - collision detection
        self.contacts.clear();
        for (id_a, id_b) in pairs {
            if let (Some(body_a), Some(body_b)) = (self.bodies.get(&id_a), self.bodies.get(&id_b)) {
                if let Some(manifold) = self.collide(body_a, body_b) {
                    if !manifold.contacts.is_empty() {
                        self.contacts.push(manifold);
                    }
                }
            }
        }

        // Solve velocity constraints
        for _ in 0..self.velocity_iterations {
            for manifold in &mut self.contacts {
                self.solve_velocity_constraint(manifold);
            }
            for joint in &mut self.joints {
                joint.solve_velocity(self, self.time_step);
            }
        }

        // Integrate velocities
        for body in self.bodies.values_mut() {
            if body.body_type == BodyType::Dynamic && body.awake {
                body.position += body.velocity * self.time_step;
                body.rotation += body.angular_velocity * self.time_step;
            }
        }

        // Solve position constraints
        for _ in 0..self.position_iterations {
            for manifold in &mut self.contacts {
                self.solve_position_constraint(manifold);
            }
            for joint in &mut self.joints {
                joint.solve_position(self, self.time_step);
            }
        }

        // Update broad phase
        for (id, body) in &self.bodies {
            if body.body_type != BodyType::Static {
                let aabb = body.shape.aabb(body.position, body.rotation);
                self.broad_phase.update_body(*id, aabb);
            }
        }

        // Sleep detection
        self.update_sleep_states();
    }

    fn collide(&self, a: &Body, b: &Body) -> Option<ContactManifold> {
        let pos_a = parry2d::math::Isometry::new(a.position.into(), a.rotation);
        let pos_b = parry2d::math::Isometry::new(b.position.into(), b.rotation);

        let shape_a = self.body_shape_to_parry(&a.shape);
        let shape_b = self.body_shape_to_parry(&b.shape);

        parry2d::query::contact(&pos_a, shape_a.as_ref(), &pos_b, shape_b.as_ref(), 0.01)
            .ok()
            .and_then(|c| c)
            .map(|contact| ContactManifold {
                body_a: a.id,
                body_b: b.id,
                contacts: vec![Contact {
                    local1: contact.point1.into(),
                    local2: contact.point2.into(),
                    normal: contact.normal1.into(),
                    depth: contact.dist,
                    friction: a.friction.min(b.friction),
                    restitution: a.restitution.max(b.restitution),
                }],
            })
    }

    fn body_shape_to_parry(&self, shape: &BodyShape) -> Box<dyn Shape> {
        match shape {
            BodyShape::Circle { radius } => Box::new(Ball::new(*radius)),
            BodyShape::Box { half_extents } => Box::new(Cuboid::new(*half_extents)),
            BodyShape::Capsule { half_height, radius } => Box::new(parry2d::shape::Capsule::new(*half_height, *radius)),
            BodyShape::ConvexPolygon { vertices } => {
                let points: Vec<Point2<Real>> = vertices.iter().map(|v| Point2::new(v.x, v.y)).collect();
                Box::new(ConvexPolygon::from_points(&points).unwrap_or_else(|_| Cuboid::new(Vector2::new(0.5, 0.5))))
            }
            BodyShape::Segment { a, b } => Box::new(Segment::new(a.into(), b.into())),
        }
    }

    fn solve_velocity_constraint(&self, manifold: &mut ContactManifold) {
        let (Some(body_a), Some(body_b)) = (self.bodies.get(&manifold.body_a), self.bodies.get(&manifold.body_b)) else { return; };
        let (inv_mass_a, inv_mass_b) = (body_a.inv_mass, body_b.inv_mass);
        let (inv_inertia_a, inv_inertia_b) = (body_a.inv_inertia, body_b.inv_inertia);

        for contact in &mut manifold.contacts {
            let normal = contact.normal;
            let ra = contact.local1 - self.bodies[&manifold.body_a].position;
            let rb = contact.local2 - self.bodies[&manifold.body_b].position;

            let relative_velocity = body_b.velocity + body_b.angular_velocity * Vec2::new(-rb.y, rb.x)
                - body_a.velocity - body_a.angular_velocity * Vec2::new(-ra.y, ra.x);

            let normal_velocity = relative_velocity.dot(&contact.normal);
            if normal_velocity > 0.0 { continue; }

            let inv_mass_sum = inv_mass_a + inv_mass_b;
            let ra_cross_n = ra.x * normal.y - ra.y * normal.x;
            let rb_cross_n = rb.x * normal.y - rb.y * normal.x;
            let inv_inertia_sum = inv_mass_sum + ra_cross_n * ra_cross_n * body_a.inv_inertia + rb_cross_n * rb_cross_n * body_b.inv_inertia;

            if inv_inertia_sum <= 0.0 { continue; }

            let restitution = contact.restitution;
            let j = -(1.0 + restitution) * normal_velocity / inv_inertia_sum;
            let impulse = normal * j;

            // Apply impulse
        }
    }

    fn solve_position_constraint(&self, manifold: &mut ContactManifold) {
        // Baumgarte stabilization
    }

    fn update_sleep_states(&mut self) {
        // Put bodies to sleep if velocity is low for several frames
    }
}

/// Broad phase collision detection
pub struct BroadPhase {
    body_aabbs: HashMap<u64, Aabb>,
    grid: SpatialGrid,
}

impl BroadPhase {
    pub fn new() -> Self {
        Self {
            body_aabbs: HashMap::new(),
            grid: SpatialGrid::new(50.0), // 50 unit cell size
        }
    }

    pub fn add_body(&mut self, id: u64, aabb: Aabb) {
        self.body_aabbs.insert(id, aabb);
        self.grid.insert(id, aabb);
    }

    pub fn remove_body(&mut self, id: u64) {
        if let Some(aabb) = self.body_aabbs.remove(&id) {
            self.grid.remove(id, aabb);
        }
    }

    pub fn update_body(&mut self, id: u64, aabb: Aabb) {
        if let Some(old) = self.body_aabbs.insert(id, aabb) {
            self.grid.remove(id, old);
            self.grid.insert(id, aabb);
        }
    }

    pub fn potential_pairs(&self) -> Vec<(u64, u64)> {
        self.grid.potential_pairs()
    }
}

/// Spatial grid for broad phase
struct SpatialGrid {
    cell_size: f32,
    cells: HashMap<(i32, i32), Vec<u64>>,
}

impl SpatialGrid {
    fn new(cell_size: f32) -> Self {
        Self {
            cell_size,
            cells: HashMap::new(),
        }
    }

    fn insert(&mut self, id: u64, aabb: Aabb) {
        let (min_x, min_y, max_x, max_y) = self.aabb_to_cells(&aabb);
        for x in min_x..=max_x {
            for y in min_y..=max_y {
                self.cells.entry((x, y)).or_default().push(id);
            }
        }
    }

    fn remove(&mut self, id: u64, aabb: Aabb) {
        let (min_x, min_y, max_x, max_y) = self.aabb_to_cells(&aabb);
        for x in min_x..=max_x {
            for y in min_y..=max_y {
                if let Some(list) = self.cells.get_mut(&(x, y)) {
                    list.retain(|&i| i != id);
                }
            }
        }
    }

    fn aabb_to_cells(&self, aabb: &Aabb) -> (i32, i32, i32, i32) {
        let cs = self.cell_size;
        (
            (aabb.min.x / cs).floor() as i32,
            (aabb.min.y / cs).floor() as i32,
            (aabb.max.x / cs).floor() as i32,
            (aabb.max.y / cs).floor() as i32,
        )
    }

    fn potential_pairs(&self) -> Vec<(u64, u64)> {
        let mut pairs = Vec::new();
        let mut seen = std::collections::HashSet::new();

        for list in self.cells.values() {
            for i in 0..list.len() {
                for j in i+1..list.len() {
                    let a = list[i];
                    let b = list[j];
                    let key = (a.min(b), a.max(b));
                    if seen.insert(key) {
                        pairs.push((a, b));
                    }
                }
            }
        }
        pairs
    }
}

/// Joint trait
pub trait Joint: Send + Sync {
    fn body_a(&self) -> u64;
    fn body_b(&self) -> u64;
    fn solve_velocity(&mut self, world: &mut World, dt: f32);
    fn solve_position(&mut self, world: &mut World, dt: f32);
}

/// Distance joint
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DistanceJoint {
    pub body_a: u64,
    pub body_b: u64,
    pub anchor_a: Vec2,
    pub anchor_b: Vec2,
    pub length: f32,
    pub stiffness: f32,
    pub damping: f32,
}

impl Joint for DistanceJoint {
    fn body_a(&self) -> u64 { self.body_a }
    fn body_b(&self) -> u64 { self.body_b }

    fn solve_velocity(&mut self, world: &mut World, dt: f32) {
        let (Some(body_a), Some(body_b)) = (world.bodies.get_mut(&self.body_a), world.bodies.get_mut(&self.body_b)) else { return; };

        let world_anchor_a = body_a.local_to_world(self.anchor_a);
        let world_anchor_b = body_b.local_to_world(self.anchor_b);
        let axis = world_anchor_b - world_anchor_a;
        let current_length = axis.norm();

        if current_length < 1e-6 { return; }

        let dir = axis / current_length;
        let velocity_diff = body_b.velocity - body_a.velocity;
        let vel_along = velocity_diff.dot(&axis.normalize());

        let correction = (current_length - self.length) * self.stiffness + vel_along * self.damping;
        let impulse = axis.normalize() * correction * dt;

        if body_a.body_type == BodyType::Dynamic {
            body_a.velocity += impulse * body_a.inv_mass;
        }
        if body_b.body_type == BodyType::Dynamic {
            body_b.velocity -= impulse * body_b.inv_mass;
        }
    }

    fn solve_position(&mut self, world: &mut World, dt: f32) {
        // Position correction for drift
    }
}

/// Revolute joint
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RevoluteJoint {
    pub body_a: u64,
    pub body_b: u64,
    pub anchor_a: Vec2,
    pub anchor_b: Vec2,
    pub motor_speed: f32,
    pub max_motor_torque: f32,
    pub enable_motor: bool,
    pub lower_limit: f32,
    pub upper_limit: f32,
    pub enable_limit: bool,
}

impl Joint for RevoluteJoint {
    fn body_a(&self) -> u64 { self.body_a }
    fn body_b(&self) -> u64 { self.body_b }

    fn solve_velocity(&mut self, world: &mut World, dt: f32) {
        // Motor and limit constraints
    }

    fn solve_position(&mut self, world: &mut World, dt: f32) {
        // Anchor alignment
    }
}

/// Prismatic joint
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PrismaticJoint {
    pub body_a: u64,
    pub body_b: u64,
    pub anchor_a: Vec2,
    pub anchor_b: Vec2,
    pub axis: Vec2,
    pub lower_limit: f32,
    pub upper_limit: f32,
    pub enable_limit: bool,
    pub motor_force: f32,
    pub motor_speed: f32,
    pub enable_motor: bool,
}

impl Joint for PrismaticJoint {
    fn body_a(&self) -> u64 { self.body_a }
    fn body_b(&self) -> u64 { self.body_b }

    fn solve_velocity(&mut self, world: &mut World, dt: f32) {}
    fn solve_position(&mut self, world: &mut World, dt: f32) {}
}

/// Raycast result
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RaycastHit {
    pub body_id: u64,
    pub point: Vec2,
    pub normal: Vec2,
    pub fraction: f32,
}

/// Raycast
pub fn raycast(world: &World, origin: Vec2, direction: Vec2, max_fraction: f32) -> Option<RaycastHit> {
    let dir_norm = direction.normalize();
    let mut closest_hit: Option<RaycastHit> = None;
    let mut closest_fraction = max_fraction;

    for (id, body) in &world.bodies {
        let shape = &body.shape;
        let pos = body.position;
        let rot = body.rotation;

        // Transform ray to local space
        let cos = rot.cos();
        let sin = rot.sin();
        let local_origin = Vec2::new(
            cos * (origin.x - pos.x) + sin * (origin.y - pos.y),
            -sin * (origin.x - pos.x) + cos * (origin.y - pos.y),
        );
        let local_dir = Vec2::new(
            cos * dir_norm.x + sin * dir_norm.y,
            -sin * dir_norm.x + cos * dir_norm.y,
        );

        // Raycast against shape
        if let Some(fraction) = raycast_shape(local_origin, local_dir, &body.shape) {
            if fraction < closest_fraction {
                closest_fraction = fraction;
                let hit_point = origin + dir_norm * fraction * max_fraction;
                closest_hit = Some(RaycastHit {
                    body_id: *id,
                    point: hit_point,
                    normal: Vec2::new(0.0, 0.0), // Simplified
                    fraction,
                });
            }
        }
    }

    closest_hit
}

fn raycast_shape(origin: Vec2, direction: Vec2, shape: &BodyShape) -> Option<f32> {
    match shape {
        BodyShape::Circle { radius } => {
            // Ray-circle intersection
            let oc = origin;
            let a = direction.dot(&direction);
            let b = 2.0 * oc.dot(&direction);
            let c = oc.dot(&oc) - radius * radius;
            let disc = b * b - 4.0 * a * c;
            if disc < 0.0 { return None; }
            let t = (-b - disc.sqrt()) / (2.0 * a);
            if t >= 0.0 { Some(t) } else { None }
        }
        BodyShape::Box { half_extents } => {
            // Slab method
            let inv_dir = Vec2::new(1.0 / direction.x, 1.0 / direction.y);
            let t1 = (-half_extents.x - origin.x) * inv_dir.x;
            let t2 = (half_extents.x - origin.x) * inv_dir.x;
            let t3 = (-half_extents.y - origin.y) * inv_dir.y;
            let t4 = (half_extents.y - origin.y) * inv_dir.y;

            let tmin = t1.min(t2).max(t3.min(t4));
            let tmax = t1.max(t2).min(t3.max(t4));

            if tmax >= tmin && tmax >= 0.0 {
                Some(tmin.max(0.0))
            } else {
                None
            }
        }
        _ => None,
    }
}

/// WASM bindings
#[cfg(all(target_arch = "wasm32", not(target_os = "wasi")))]
mod wasm {
    use super::*;
    use wasm_bindgen::prelude::*;

    #[wasm_bindgen]
    pub struct WasmWorld;

    #[wasm_bindgen]
    impl WasmWorld {
        #[wasm_bindgen(constructor)]
        pub fn new(gravity_x: f32, gravity_y: f32) -> Self {
            console_error_panic_hook::set_once();
            Self
        }

        #[wasm_bindgen]
        pub fn add_body(&mut self, body: JsValue) -> Result<u64, JsValue> {
            Ok(0)
        }

        #[wasm_bindgen]
        pub fn step(&mut self) -> Result<(), JsValue> {
            Ok(())
        }

        #[wasm_bindgen]
        pub fn raycast(&self, origin_x: f32, origin_y: f32, dir_x: f32, dir_y: f32, max_frac: f32) -> Result<JsValue, JsValue> {
            Ok(JsValue::NULL)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_body_creation() {
        let body = Body::new_dynamic(1, Vec2::new(0.0, 0.0), 1.0, BodyShape::Circle { radius: 0.5 });
        assert_eq!(body.mass, 1.0);
        assert_eq!(body.body_type, BodyType::Dynamic);
        assert!(body.awake);
    }

    #[test]
    fn test_static_body() {
        let body = Body::new_static(1, Vec2::new(0.0, 0.0), BodyShape::Box { half_extents: Vec2::new(1.0, 1.0) });
        assert_eq!(body.mass, 0.0);
        assert_eq!(body.body_type, BodyType::Static);
        assert!(!body.awake);
    }

    #[test]
    fn test_apply_force() {
        let mut body = Body::new_dynamic(1, Vec2::zeros(), 1.0, BodyShape::Circle { radius: 0.5 });
        body.apply_force(Vec2::new(10.0, 0.0));
        assert_eq!(body.force.x, 10.0);
    }

    #[test]
    fn test_aabb_intersection() {
        let a = Aabb { min: Vec2::new(0.0, 0.0), max: Vec2::new(1.0, 1.0) };
        let b = Aabb { min: Vec2::new(0.5, 0.5), max: Vec2::new(1.5, 1.5) };
        let c = Aabb { min: Vec2::new(2.0, 2.0), max: Vec2::new(3.0, 3.0) };

        assert!(a.intersects(&b));
        assert!(!a.intersects(&c));
    }

    #[test]
    fn test_world_step() {
        let mut world = World::new(Vec2::new(0.0, -9.81));
        let ground = Body::new_static(1, Vec2::new(0.0, -10.0), BodyShape::Box { half_extents: Vec2::new(50.0, 10.0) });
        world.add_body(ground);

        let ball = Body::new_dynamic(2, Vec2::new(0.0, 0.0), 1.0, BodyShape::Circle { radius: 0.5 });
        world.add_body(ball);

        world.step();
        assert!(world.bodies.get(&2).unwrap().position.y < 0.0);
    }

    #[test]
    fn test_broad_phase() {
        let mut bp = BroadPhase::new();
        bp.add_body(1, Aabb { min: Vec2::new(0.0, 0.0), max: Vec2::new(1.0, 1.0) });
        bp.add_body(2, Aabb { min: Vec2::new(0.5, 0.5), max: Vec2::new(1.5, 1.5) });
        bp.add_body(3, Aabb { min: Vec2::new(10.0, 10.0), max: Vec2::new(11.0, 11.0) });

        let pairs = bp.potential_pairs();
        assert!(pairs.contains(&(1, 2)) || pairs.contains(&(2, 1)));
        assert!(!pairs.iter().any(|&(a, b)| (a == 1 && b == 3) || (a == 3 && b == 1)));
    }

    #[test]
    fn test_raycast_circle() {
        let hit = raycast_shape(Vec2::new(-2.0, 0.0), Vec2::new(1.0, 0.0), &BodyShape::Circle { radius: 1.0 });
        assert_eq!(hit, Some(1.0)); // Hits at distance 1 from origin

        let miss = raycast_shape(Vec2::new(-2.0, 2.0), Vec2::new(1.0, 0.0), &BodyShape::Circle { radius: 1.0 });
        assert_eq!(miss, None);
    }

    #[test]
    fn test_raycast_box() {
        let hit = raycast_shape(Vec2::new(-2.0, 0.0), Vec2::new(1.0, 0.0), &BodyShape::Box { half_extents: Vec2::new(1.0, 1.0) });
        assert_eq!(hit, Some(1.0));
    }
}